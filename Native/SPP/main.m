#import <AppKit/AppKit.h>
#import <CommonCrypto/CommonDigest.h>
#import <IOBluetooth/IOBluetooth.h>
#import <errno.h>
#import <signal.h>
#import <stdint.h>
#import <unistd.h>

typedef NS_ENUM(NSInteger, SPPPhase) {
    SPPPhaseOpening,
    SPPPhaseAwaitingConfig,
    SPPPhaseWriting,
    SPPPhaseAwaitingCompletion,
    SPPPhaseFinished,
};

static const NSTimeInterval SPPStartDelay = 0.1;
static const NSTimeInterval SPPOpenTimeout = 3.0;
static const NSTimeInterval SPPConfigTimeout = 6.0;
static const NSTimeInterval SPPCompletionTimeout = 30.0;
static const NSTimeInterval SPPOverallTimeout = 42.0;
static const NSTimeInterval SPPCallerTimeout = 45.0;
static const useconds_t SPPWatchdogPollMicroseconds = 100000;

static BOOL SPPTimeoutsAreCoherent(void) {
    NSTimeInterval maximumPhaseTime =
        SPPStartDelay + SPPOpenTimeout + SPPConfigTimeout + SPPCompletionTimeout;
    return maximumPhaseTime < SPPOverallTimeout && SPPOverallTimeout < SPPCallerTimeout;
}

typedef struct {
    BOOL armed;
    BOOL sawCompletion;
    uint8_t pending[19];
    NSUInteger pendingLength;
} StatusParser;

static void StatusParserConsume(StatusParser *parser, NSUInteger count) {
    NSCAssert(count <= parser->pendingLength, @"invalid status parser consume");
    parser->pendingLength -= count;
    if (parser->pendingLength) {
        memmove(parser->pending, parser->pending + count, parser->pendingLength);
    }
}

static void StatusParserParse(StatusParser *parser) {
    static const uint8_t configPrefix[] = {'C', 'O', 'N', 'F', 'I', 'G', ' '};
    while (parser->pendingLength) {
        uint8_t first = parser->pending[0];
        if (first == 0xF0) {
            if (parser->pendingLength < 4) return;
            StatusParserConsume(parser, 4);
            continue;
        }
        if (first == 0x63) {
            if (parser->pendingLength < 2) return;
            if (parser->pending[1] == 0x00) {
                parser->sawCompletion = YES;
                StatusParserConsume(parser, 2);
                continue;
            }
            if (parser->pending[1] == 0x20) {
                if (parser->pendingLength < 5) return;
                StatusParserConsume(parser, 5);
                continue;
            }
            StatusParserConsume(parser, 1);
            continue;
        }
        if (first == configPrefix[0]) {
            NSUInteger comparable = MIN(parser->pendingLength, sizeof(configPrefix));
            if (memcmp(parser->pending, configPrefix, comparable) != 0) {
                StatusParserConsume(parser, 1);
                continue;
            }
            if (parser->pendingLength < sizeof(configPrefix)) return;
            if (parser->pendingLength < sizeof(parser->pending)) return;
            if (parser->pending[17] == '\r' && parser->pending[18] == '\n') {
                StatusParserConsume(parser, sizeof(parser->pending));
            } else {
                StatusParserConsume(parser, 1);
            }
            continue;
        }
        StatusParserConsume(parser, 1);
    }
}

static void StatusParserArm(StatusParser *parser) {
    memset(parser, 0, sizeof(*parser));
    parser->armed = YES;
}

static void StatusParserFeed(StatusParser *parser, const uint8_t *bytes, NSUInteger length) {
    if (!parser->armed) return;
    for (NSUInteger i = 0; i < length; i++) {
        NSCAssert(parser->pendingLength < sizeof(parser->pending), @"status parser overflow");
        parser->pending[parser->pendingLength++] = bytes[i];
        StatusParserParse(parser);
    }
}

static BOOL PrintCanComplete(NSUInteger bytesWritten, NSUInteger expectedBytes,
                             StatusParser parser) {
    return bytesWritten == expectedBytes && parser.sawCompletion;
}

/// HP6-C replies in `64 cmd seq len16le payload chk16 34 12 9b` frames. The
/// parser keeps only what a frame needs: the serial-number reply (`f2`) is the
/// handshake, and a print is finished once a status frame (`ff`) has reported
/// printing and a later one reports idle again. Status byte 3 carries the
/// printing bit; the rest of that payload is battery and paper state we ignore.
#define HP6_FRAME_OVERHEAD 10
#define HP6_MAX_FRAME 600

typedef struct {
    BOOL sawSerial;
    BOOL sawPrinting;
    BOOL sawCompletion;
    uint8_t pending[HP6_MAX_FRAME];
    NSUInteger pendingLength;
} Hp6Parser;

static void Hp6ParserConsume(Hp6Parser *parser, NSUInteger count) {
    NSCAssert(count <= parser->pendingLength, @"invalid HP6 parser consume");
    parser->pendingLength -= count;
    if (parser->pendingLength) {
        memmove(parser->pending, parser->pending + count, parser->pendingLength);
    }
}

static void Hp6ParserParse(Hp6Parser *parser) {
    while (parser->pendingLength) {
        if (parser->pending[0] != 0x64) {
            Hp6ParserConsume(parser, 1);
            continue;
        }
        if (parser->pendingLength < 5) return;
        NSUInteger payload = (NSUInteger)parser->pending[3] | ((NSUInteger)parser->pending[4] << 8);
        NSUInteger total = payload + HP6_FRAME_OVERHEAD;
        if (total > HP6_MAX_FRAME) {
            // Not a frame we can hold: resynchronise on the next 0x64.
            Hp6ParserConsume(parser, 1);
            continue;
        }
        if (parser->pendingLength < total) return;
        if (parser->pending[total - 1] != 0x9B) {
            Hp6ParserConsume(parser, 1);
            continue;
        }
        uint8_t command = parser->pending[1];
        if (command == 0xF2) parser->sawSerial = YES;
        if (command == 0xFF && payload >= 3) {
            BOOL printing = (parser->pending[7] & 0x08) != 0;
            if (printing) {
                parser->sawPrinting = YES;
            } else if (parser->sawPrinting) {
                parser->sawCompletion = YES;
            }
        }
        Hp6ParserConsume(parser, total);
    }
}

static void Hp6ParserArm(Hp6Parser *parser) {
    BOOL serial = parser->sawSerial;
    memset(parser, 0, sizeof(*parser));
    parser->sawSerial = serial;
}

static void Hp6ParserFeed(Hp6Parser *parser, const uint8_t *bytes, NSUInteger length) {
    for (NSUInteger i = 0; i < length; i++) {
        if (parser->pendingLength == sizeof(parser->pending)) {
            // Keep the newest bytes so a resynchronising stream still parses.
            Hp6ParserConsume(parser, 1);
        }
        parser->pending[parser->pendingLength++] = bytes[i];
        Hp6ParserParse(parser);
    }
}

/// `64 12 seq 00 00` + trailer: the serial-number query the vendor app sends
/// first. Reusing it as our handshake keeps the helper's "the printer answered
/// before any job bytes went out" guarantee identical for both printers.
static NSData *Hp6SerialQuery(void) {
    const uint8_t query[] = {0x64, 0x12, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x9B};
    return [NSData dataWithBytes:query length:sizeof(query)];
}

static BOOL HasCompleteConfigResponse(NSMutableData *data) {
    static const uint8_t prefix[] = {'C', 'O', 'N', 'F', 'I', 'G', ' '};
    static const NSUInteger responseLength = 19;
    const uint8_t *bytes = data.bytes;
    for (NSUInteger offset = 0; offset + responseLength <= data.length; offset++) {
        if (memcmp(bytes + offset, prefix, sizeof(prefix)) == 0 &&
            bytes[offset + 17] == '\r' && bytes[offset + 18] == '\n') return YES;
    }
    if (data.length > responseLength - 1) {
        [data replaceBytesInRange:NSMakeRange(0, data.length - (responseLength - 1))
                         withBytes:NULL length:0];
    }
    return NO;
}

static NSString *SHA256Hex(NSData *data) {
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    NSMutableString *hex = [NSMutableString stringWithCapacity:CC_SHA256_DIGEST_LENGTH * 2];
    for (NSUInteger i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) {
        [hex appendFormat:@"%02x", digest[i]];
    }
    return hex;
}

static BOOL IsIntegerNumber(id value) {
    if (![value isKindOfClass:NSNumber.class]) return NO;
    double number = [value doubleValue];
    return isfinite(number) && number == floor(number);
}

static BOOL IsAbsolutePath(id value) {
    return [value isKindOfClass:NSString.class] && [value length] > 1 && [value hasPrefix:@"/"];
}

static BOOL IsLowercaseSHA256(id value) {
    if (![value isKindOfClass:NSString.class] || [value length] != 64) return NO;
    NSCharacterSet *invalid = [[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet];
    return [value rangeOfCharacterFromSet:invalid].location == NSNotFound;
}

static NSDictionary *ReadJSON(NSString *path, NSError **error) {
    NSData *data = [NSData dataWithContentsOfFile:path options:0 error:error];
    if (!data) return nil;
    id object = [NSJSONSerialization JSONObjectWithData:data options:0 error:error];
    if (![object isKindOfClass:NSDictionary.class]) {
        if (error) {
            *error = [NSError errorWithDomain:@"Pm290SPP" code:1
                                     userInfo:@{NSLocalizedDescriptionKey: @"request must be a JSON object"}];
        }
        return nil;
    }
    return object;
}

static BOOL ValidateRequest(NSDictionary *raw, NSString *requestPath,
                            NSDictionary **validated, NSData **job, NSString **message) {
    if (![raw[@"version"] isEqual:@1]) {
        *message = @"request version must be 1";
        return NO;
    }
    NSString *requestID = raw[@"id"];
    if (![requestID isKindOfClass:NSString.class] || ![[NSUUID alloc] initWithUUIDString:requestID]) {
        *message = @"request id must be a UUID";
        return NO;
    }
    NSString *action = raw[@"action"];
    if (![action isEqualToString:@"print"] && ![action isEqualToString:@"probe"]) {
        *message = @"action must be print or probe";
        return NO;
    }
    if (!IsAbsolutePath(requestPath) || !IsAbsolutePath(raw[@"resultPath"])) {
        *message = @"request and result paths must be absolute";
        return NO;
    }
    if (!IsIntegerNumber(raw[@"parentPID"]) || [raw[@"parentPID"] longLongValue] <= 1) {
        *message = @"parentPID must be a positive process id";
        return NO;
    }
    NSString *name = raw[@"name"] ?: @"PM290";
    if (![name isKindOfClass:NSString.class] || name.length == 0) {
        *message = @"name must be a non-empty string";
        return NO;
    }
    NSString *profile = raw[@"profile"] ?: @"pm290";
    if (![profile isKindOfClass:NSString.class] ||
        (![profile isEqualToString:@"pm290"] && ![profile isEqualToString:@"hp6"])) {
        *message = @"profile must be pm290 or hp6";
        return NO;
    }
    id address = raw[@"address"];
    if (address && (![address isKindOfClass:NSString.class] || [address length] == 0)) {
        *message = @"address must be a non-empty string";
        return NO;
    }
    if (!IsIntegerNumber(raw[@"jobBytes"]) || [raw[@"jobBytes"] longLongValue] < 0) {
        *message = @"jobBytes must be a non-negative integer";
        return NO;
    }

    NSMutableDictionary *request = [raw mutableCopy];
    request[@"name"] = name;
    request[@"profile"] = profile;
    if ([action isEqualToString:@"probe"]) {
        if ([raw[@"jobBytes"] unsignedLongLongValue] != 0 ||
            ![raw[@"jobSHA256"] isKindOfClass:NSString.class] || [raw[@"jobSHA256"] length] != 0 ||
            raw[@"jobPath"] != nil) {
            *message = @"probe must omit jobPath and use zero bytes with an empty digest";
            return NO;
        }
        *validated = request;
        *job = [NSData data];
        return YES;
    }

    if (!IsAbsolutePath(raw[@"jobPath"]) || !IsLowercaseSHA256(raw[@"jobSHA256"])) {
        *message = @"print requires an absolute jobPath and lowercase SHA-256";
        return NO;
    }
    unsigned long long expected = [raw[@"jobBytes"] unsignedLongLongValue];
    if (expected == 0 || expected > NSUIntegerMax || expected > UINT32_MAX) {
        *message = @"print jobBytes is out of range";
        return NO;
    }
    NSError *readError = nil;
    NSData *jobData = [NSData dataWithContentsOfFile:raw[@"jobPath"]
                                              options:NSDataReadingMappedIfSafe
                                                error:&readError];
    if (!jobData) {
        *message = [NSString stringWithFormat:@"cannot read job: %@", readError.localizedDescription];
        return NO;
    }
    if (jobData.length != (NSUInteger)expected) {
        *message = @"job length does not match jobBytes";
        return NO;
    }
    if (![[SHA256Hex(jobData) lowercaseString] isEqualToString:raw[@"jobSHA256"]]) {
        *message = @"job SHA-256 mismatch";
        return NO;
    }
    *validated = request;
    *job = jobData;
    return YES;
}

static BOOL WriteAtomicResult(NSDictionary *result, NSString *path, NSError **error) {
    if (!IsAbsolutePath(path)) return NO;
    NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:error];
    return json && [json writeToFile:path options:NSDataWritingAtomic error:error];
}

static NSDictionary *ResultDictionary(NSDictionary *request, NSString *status,
                                      NSUInteger bytesWritten, BOOL configVerified,
                                      BOOL completion, NSString *error) {
    NSMutableDictionary *result = [@{
        @"version": @1,
        @"id": request[@"id"] ?: @"",
        @"status": status,
        @"jobSHA256": request[@"jobSHA256"] ?: @"",
        @"jobBytes": request[@"jobBytes"] ?: @0,
        @"bytesWritten": @(bytesWritten),
        @"configVerified": @(configVerified),
        @"completion": @(completion),
    } mutableCopy];
    if (error.length) result[@"error"] = error;
    return result;
}

static void WriteEarlyError(NSDictionary *raw, NSString *message) {
    NSString *path = raw[@"resultPath"];
    if (!IsAbsolutePath(path)) return;
    NSError *error = nil;
    WriteAtomicResult(ResultDictionary(raw, @"error", 0, NO, NO, message), path, &error);
}

@interface SPPController : NSObject <IOBluetoothRFCOMMChannelDelegate>
@property(nonatomic, assign) Hp6Parser hp6Parser;
@property(nonatomic, strong) NSDictionary *request;
@property(nonatomic, strong) NSData *job;
@property(nonatomic, copy) NSString *requestPath;
@property(nonatomic, strong) IOBluetoothDevice *device;
@property(nonatomic, strong) IOBluetoothRFCOMMChannel *channel;
@property(nonatomic, strong) NSMutableData *configBytes;
@property(nonatomic) dispatch_queue_t writeQueue;
@property(atomic) SPPPhase phase;
@property(nonatomic) NSInteger openPolls;
@property(nonatomic) IOReturn openReturn;
@property(atomic) NSUInteger bytesWritten;
@property(atomic) BOOL configVerified;
@property(nonatomic) BOOL writingFinished;
@property(atomic) BOOL finished;
@property(atomic) BOOL resultWritten;
@property(nonatomic) StatusParser statusParser;
@end

static SPPController *gController;

@implementation SPPController

- (instancetype)initWithRequest:(NSDictionary *)request job:(NSData *)job requestPath:(NSString *)requestPath {
    self = [super init];
    if (self) {
        _request = request;
        _job = job;
        _requestPath = [requestPath copy];
        _configBytes = [NSMutableData data];
        _writeQueue = dispatch_queue_create("local.glyphcss.pm290.spp.write", DISPATCH_QUEUE_SERIAL);
        _phase = SPPPhaseOpening;
        _statusParser = (StatusParser){0};
    }
    return self;
}

- (BOOL)parentAlive {
    pid_t parentPID = (pid_t)[self.request[@"parentPID"] intValue];
    return kill(parentPID, 0) == 0 || errno == EPERM;
}

- (void)startWatchdog {
    __weak SPPController *weakSelf = self;
    [NSThread detachNewThreadWithBlock:^{
        NSUInteger ticks = (NSUInteger)(SPPOverallTimeout * USEC_PER_SEC /
                                        SPPWatchdogPollMicroseconds);
        for (NSUInteger tick = 0; tick < ticks; tick++) {
            usleep(SPPWatchdogPollMicroseconds);
            SPPController *controller = weakSelf;
            if (!controller) _Exit(1);
            if (![controller parentAlive]) {
                [controller hardAbort:@"parent process exited"];
            }
            if (![[NSFileManager defaultManager] fileExistsAtPath:controller.requestPath]) {
                [controller hardAbort:@"request owner disappeared"];
            }
        }
        SPPController *controller = weakSelf;
        if (controller) {
            [controller hardAbort:[NSString stringWithFormat:@"%.0f-second helper watchdog expired",
                                                           SPPOverallTimeout]];
        }
        _Exit(124);
    }];
}

- (BOOL)claimFinished {
    @synchronized (self) {
        if (self.finished) return NO;
        self.finished = YES;
        self.phase = SPPPhaseFinished;
        return YES;
    }
}

- (void)hardAbort:(NSString *)message {
    @synchronized (self) {
        if (self.resultWritten) _Exit(124);
        self.finished = YES;
        self.phase = SPPPhaseFinished;
    }
    NSError *writeError = nil;
    WriteAtomicResult(ResultDictionary(self.request, @"error", self.bytesWritten,
                                       self.configVerified, NO, message),
                      self.request[@"resultPath"], &writeError);
    fprintf(stderr, "SPP_HELPER_ERROR %s\n", message.UTF8String);
    _Exit(124);
}

- (void)finishWithStatus:(NSString *)status completion:(BOOL)completion error:(NSString *)message exitCode:(int)exitCode {
    if (![self claimFinished]) return;
    [NSObject cancelPreviousPerformRequestsWithTarget:self];
    [self.channel closeChannel];
    [self.device closeConnection];
    NSError *writeError = nil;
    BOOL wrote = WriteAtomicResult(
        ResultDictionary(self.request, status, self.bytesWritten,
                         self.configVerified, completion, message),
        self.request[@"resultPath"], &writeError);
    self.resultWritten = wrote;
    if (wrote) {
        fprintf(exitCode == 0 ? stdout : stderr, "%s %s\n",
                exitCode == 0 ? "SPP_HELPER_OK" : "SPP_HELPER_ERROR",
                (message ?: status).UTF8String);
    } else {
        fprintf(stderr, "SPP_HELPER_ERROR result write failed: %s\n",
                writeError.localizedDescription.UTF8String);
        exitCode = 1;
    }
    exit(exitCode);
}

- (void)fail:(NSString *)message {
    [self finishWithStatus:@"error" completion:NO error:message exitCode:1];
}

- (BOOL)isHp6 {
    return [self.request[@"profile"] isEqualToString:@"hp6"];
}

- (IOBluetoothDevice *)selectDevice:(NSString **)message {
    NSString *address = self.request[@"address"];
    if (address.length) {
        NSString *dashed = [address stringByReplacingOccurrencesOfString:@":" withString:@"-"];
        IOBluetoothDevice *device = [IOBluetoothDevice deviceWithAddressString:dashed];
        if (!device) {
            *message = @"requested Bluetooth address is not a device";
            return nil;
        }
        // HP6-C drops its link key whenever the phone app re-pairs, so macOS
        // reports it unpaired while it is still reachable; connecting by
        // address re-pairs it. The PM290 keeps its key and must stay paired.
        if (!device.isPaired && !self.isHp6) {
            *message = @"requested Bluetooth device is not paired";
            return nil;
        }
        return device;
    }

    NSString *wanted = self.request[@"name"];
    NSMutableArray<IOBluetoothDevice *> *matches = [NSMutableArray array];
    for (IOBluetoothDevice *device in IOBluetoothDevice.pairedDevices) {
        NSString *deviceName = device.name ?: @"";
        if ([deviceName rangeOfString:wanted options:NSCaseInsensitiveSearch].location != NSNotFound) {
            [matches addObject:device];
        }
    }
    if (matches.count != 1) {
        *message = matches.count == 0
            ? [NSString stringWithFormat:@"no paired Bluetooth device matches %@", wanted]
            : [NSString stringWithFormat:@"multiple paired Bluetooth devices match %@; pass address", wanted];
        return nil;
    }
    return matches.firstObject;
}

- (void)start {
    if (![self parentAlive]) {
        [self fail:@"parent process exited before Bluetooth setup"];
        return;
    }
    NSString *selectionError = nil;
    self.device = [self selectDevice:&selectionError];
    if (!self.device) {
        [self fail:selectionError];
        return;
    }

    if (self.isHp6 && !self.device.isConnected) {
        // HP6-C refuses the RFCOMM open (and its SDP query hangs) unless the
        // baseband connection is already up. The PM290 needs no such nudge.
        IOReturn connected = [self.device openConnection];
        if (connected != kIOReturnSuccess) {
            [self fail:[NSString stringWithFormat:@"could not open the Bluetooth connection (0x%08x)",
                        connected]];
            return;
        }
    }

    BluetoothRFCOMMChannelID channelID = 1;
    IOBluetoothSDPServiceRecord *record =
        [self.device getServiceRecordForUUID:[IOBluetoothSDPUUID uuid16:0x1101]];
    if (record) {
        BluetoothRFCOMMChannelID cached = 0;
        if ([record getRFCOMMChannelID:&cached] == kIOReturnSuccess && cached != 0) {
            channelID = cached;
        }
    }

    IOBluetoothRFCOMMChannel *opened = nil;
    self.openReturn = [self.device openRFCOMMChannelSync:&opened withChannelID:channelID delegate:self];
    self.channel = opened;
    self.openPolls = 0;
    [self pollOpen];
}

- (void)pollOpen {
    if (self.finished || self.phase != SPPPhaseOpening) return;
    if (self.channel.isOpen) {
        [self beginConfigQuery];
        return;
    }
    NSInteger pollLimit = (NSInteger)(SPPOpenTimeout / SPPStartDelay);
    if (++self.openPolls >= pollLimit) {
        [self fail:[NSString stringWithFormat:@"RFCOMM channel did not open (0x%08x)", self.openReturn]];
        return;
    }
    [self performSelector:@selector(pollOpen) withObject:nil afterDelay:SPPStartDelay];
}

- (void)beginConfigQuery {
    if (self.phase != SPPPhaseOpening || !self.channel.isOpen) return;
    self.phase = SPPPhaseAwaitingConfig;
    [self.configBytes setLength:0];
    [self performSelector:@selector(configTimedOut) withObject:nil afterDelay:SPPConfigTimeout];
    __weak SPPController *weakSelf = self;
    NSData *hp6Query = self.isHp6 ? Hp6SerialQuery() : nil;
    dispatch_async(self.writeQueue, ^{
        SPPController *controller = weakSelf;
        if (!controller) return;
        if (hp6Query) {
            IOReturn hp6Result = [controller.channel writeSync:(void *)hp6Query.bytes
                                                        length:(UInt16)hp6Query.length];
            if (hp6Result != kIOReturnSuccess) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    [controller fail:[NSString stringWithFormat:@"serial query write failed (0x%08x)",
                                      hp6Result]];
                });
            }
            return;
        }
        const char query[] = "CONFIG?\r\n";
        IOReturn result = [controller.channel writeSync:(void *)query length:(UInt16)(sizeof(query) - 1)];
        if (result != kIOReturnSuccess) {
            dispatch_async(dispatch_get_main_queue(), ^{
                [controller fail:[NSString stringWithFormat:@"CONFIG write failed (0x%08x)", result]];
            });
        }
    });
}

- (void)configTimedOut {
    if (self.phase != SPPPhaseAwaitingConfig) return;
    [self fail:self.isHp6 ? @"serial-number reply timed out" : @"CONFIG response timed out"];
}

- (void)completionTimedOut {
    if (self.phase == SPPPhaseWriting || self.phase == SPPPhaseAwaitingCompletion) {
        [self fail:self.isHp6 ? @"printer never reported printing then idle"
                              : @"print completion 6300 timed out"];
    }
}

- (void)receivedConfig {
    if (self.phase != SPPPhaseAwaitingConfig) return;
    self.configVerified = YES;
    if ([self.request[@"action"] isEqualToString:@"probe"]) {
        [self finishWithStatus:@"complete" completion:NO error:nil exitCode:0];
        return;
    }
    if (![self parentAlive] || ![[NSFileManager defaultManager] fileExistsAtPath:self.requestPath]) {
        [self fail:@"request owner disappeared before job send"];
        return;
    }

    self.phase = SPPPhaseWriting;
    self.bytesWritten = 0;
    self.writingFinished = NO;
    if (self.isHp6) {
        Hp6Parser hp6 = self.hp6Parser;
        Hp6ParserArm(&hp6);
        self.hp6Parser = hp6;
    } else {
        StatusParser parser = self.statusParser;
        StatusParserArm(&parser);
        self.statusParser = parser;
    }
    [self performSelector:@selector(completionTimedOut) withObject:nil afterDelay:SPPCompletionTimeout];

    __weak SPPController *weakSelf = self;
    dispatch_async(self.writeQueue, ^{
        SPPController *controller = weakSelf;
        if (!controller) return;
        @autoreleasepool {
            const uint8_t *bytes = controller.job.bytes;
            NSUInteger offset = 0;
            BluetoothRFCOMMMTU mtu = [controller.channel getMTU];
            NSUInteger chunkLimit = MIN((NSUInteger)1024, (NSUInteger)mtu);
            if (chunkLimit == 0) {
                dispatch_async(dispatch_get_main_queue(), ^{ [controller fail:@"RFCOMM reported a zero MTU"]; });
                return;
            }
            while (offset < controller.job.length) {
                if (![controller parentAlive] ||
                    ![[NSFileManager defaultManager] fileExistsAtPath:controller.requestPath]) {
                    NSUInteger accepted = offset;
                    dispatch_async(dispatch_get_main_queue(), ^{
                        controller.bytesWritten = accepted;
                        [controller fail:@"request owner disappeared during job send"];
                    });
                    return;
                }
                NSUInteger count = MIN(chunkLimit, controller.job.length - offset);
                IOReturn result = [controller.channel writeSync:(void *)(bytes + offset) length:(UInt16)count];
                if (result != kIOReturnSuccess) {
                    NSUInteger accepted = offset;
                    dispatch_async(dispatch_get_main_queue(), ^{
                        controller.bytesWritten = accepted;
                        [controller fail:[NSString stringWithFormat:@"job write failed after %lu bytes (0x%08x)",
                                          (unsigned long)accepted, result]];
                    });
                    return;
                }
                offset += count;
                controller.bytesWritten = offset;
                if (offset < controller.job.length) usleep(3000);
            }
            dispatch_async(dispatch_get_main_queue(), ^{
                controller.bytesWritten = offset;
                controller.writingFinished = YES;
                controller.phase = SPPPhaseAwaitingCompletion;
                [controller maybeFinishPrint];
            });
        }
    });
}

- (void)maybeFinishPrint {
    if (!self.writingFinished) return;
    BOOL complete = self.isHp6
        ? (self.bytesWritten == self.job.length && self.hp6Parser.sawCompletion)
        : PrintCanComplete(self.bytesWritten, self.job.length, self.statusParser);
    if (!complete) return;
    [self finishWithStatus:@"complete" completion:YES error:nil exitCode:0];
}

- (void)consumeData:(NSData *)data {
    if (self.finished) return;
    if (self.isHp6) {
        Hp6Parser parser = self.hp6Parser;
        Hp6ParserFeed(&parser, data.bytes, data.length);
        self.hp6Parser = parser;
        if (self.phase == SPPPhaseAwaitingConfig && parser.sawSerial) {
            [self receivedConfig];
            return;
        }
        if (self.phase == SPPPhaseWriting || self.phase == SPPPhaseAwaitingCompletion) {
            [self maybeFinishPrint];
        }
        return;
    }
    if (self.phase == SPPPhaseAwaitingConfig) {
        [self.configBytes appendData:data];
        if (self.configBytes.length > 4096) {
            [self.configBytes replaceBytesInRange:NSMakeRange(0, self.configBytes.length - 4096)
                                         withBytes:NULL length:0];
        }
        if (HasCompleteConfigResponse(self.configBytes)) {
            [self receivedConfig];
        }
        return;
    }
    if (self.phase == SPPPhaseWriting || self.phase == SPPPhaseAwaitingCompletion) {
        StatusParser parser = self.statusParser;
        StatusParserFeed(&parser, data.bytes, data.length);
        self.statusParser = parser;
        [self maybeFinishPrint];
    }
}

- (void)rfcommChannelOpenComplete:(IOBluetoothRFCOMMChannel *)channel status:(IOReturn)error {
    dispatch_async(dispatch_get_main_queue(), ^{
        self.channel = channel ?: self.channel;
        self.openReturn = error;
        [self pollOpen];
    });
}

- (void)rfcommChannelData:(IOBluetoothRFCOMMChannel *)channel
                     data:(void *)bytes length:(size_t)length {
    NSData *copy = [NSData dataWithBytes:bytes length:length];
    dispatch_async(dispatch_get_main_queue(), ^{ [self consumeData:copy]; });
}

- (void)rfcommChannelClosed:(IOBluetoothRFCOMMChannel *)channel {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!self.finished) [self fail:@"RFCOMM disconnected before completion"];
    });
}

@end

static BOOL RunSelfTests(void) {
    if (!SPPTimeoutsAreCoherent()) return NO;
    StatusParser parser = {0};
    const uint8_t stale[] = {0x63, 0x00};
    StatusParserFeed(&parser, stale, sizeof(stale));
    if (parser.sawCompletion) return NO;
    StatusParserArm(&parser);
    const uint8_t ackWithEmbeddedCompletion[] = {0xF0, 0x63, 0x00, 0xF2};
    StatusParserFeed(&parser, ackWithEmbeddedCompletion, 2);
    StatusParserFeed(&parser, ackWithEmbeddedCompletion + 2, 2);
    if (parser.sawCompletion) return NO;
    const uint8_t progressWithEmbeddedCompletion[] = {0x63, 0x20, 0x63, 0x00, 0x01};
    StatusParserFeed(&parser, progressWithEmbeddedCompletion, sizeof(progressWithEmbeddedCompletion));
    if (parser.sawCompletion) return NO;
    const uint8_t configWithEmbeddedCompletion[] = {
        'C', 'O', 'N', 'F', 'I', 'G', ' ', 0x63, 0x00, 0x00,
        0x01, 0x00, 0x00, 0x06, 0x02, 0x00, 0x00, '\r', '\n'
    };
    StatusParserFeed(&parser, configWithEmbeddedCompletion, 8);
    StatusParserFeed(&parser, configWithEmbeddedCompletion + 8,
                     sizeof(configWithEmbeddedCompletion) - 8);
    if (parser.sawCompletion) return NO;
    const uint8_t splitHead[] = {0x63};
    StatusParserFeed(&parser, splitHead, sizeof(splitHead));
    if (parser.sawCompletion) return NO;
    const uint8_t splitTail[] = {0x00};
    StatusParserFeed(&parser, splitTail, sizeof(splitTail));
    if (!parser.sawCompletion) return NO;
    if (PrintCanComplete(3, 4, parser)) return NO;
    StatusParser noCompletion = {0};
    StatusParserArm(&noCompletion);
    if (PrintCanComplete(4, 4, noCompletion)) return NO;
    if (!PrintCanComplete(4, 4, parser)) return NO;

    NSMutableData *config = [NSMutableData dataWithBytes:configWithEmbeddedCompletion length:7];
    if (HasCompleteConfigResponse(config)) return NO;
    [config appendBytes:configWithEmbeddedCompletion + 7
                 length:sizeof(configWithEmbeddedCompletion) - 7];
    if (!HasCompleteConfigResponse(config)) return NO;

    // HP6-C: handshake, split frames, and printing -> idle completion.
    Hp6Parser hp6 = {0};
    const uint8_t serialReply[] = {
        0x64, 0xF2, 0x04, 0x12, 0x00, 'H', 'P', '6', '-', 'C', 'W', 'B', 'U', '2',
        '5', '1', '0', '1', '0', '0', '8', '2', '5', 0xA3, 0x5C, 0x34, 0x12, 0x9B
    };
    Hp6ParserFeed(&hp6, serialReply, 6);
    if (hp6.sawSerial) return NO;
    Hp6ParserFeed(&hp6, serialReply + 6, sizeof(serialReply) - 6);
    if (!hp6.sawSerial) return NO;
    const uint8_t printingStatus[] = {
        0x64, 0xFF, 0x31, 0x08, 0x00, 0x01, 0x08, 0x0B, 0x10, 0x09,
        0x03, 0x19, 0x58, 0x50, 0x59, 0x34, 0x12, 0x9B
    };
    const uint8_t idleStatus[] = {
        0x64, 0xFF, 0x37, 0x08, 0x00, 0x01, 0x08, 0x03, 0x10, 0x09,
        0x03, 0x19, 0x58, 0x4B, 0x5A, 0x34, 0x12, 0x9B
    };
    // Printing seen before arming must not complete the job that follows.
    Hp6ParserFeed(&hp6, printingStatus, sizeof(printingStatus));
    Hp6ParserArm(&hp6);
    if (!hp6.sawSerial || hp6.sawPrinting) return NO;
    Hp6ParserFeed(&hp6, idleStatus, sizeof(idleStatus));
    if (hp6.sawCompletion) return NO;
    Hp6ParserFeed(&hp6, printingStatus, sizeof(printingStatus));
    if (hp6.sawCompletion || !hp6.sawPrinting) return NO;
    Hp6ParserFeed(&hp6, idleStatus, 9);
    if (hp6.sawCompletion) return NO;
    Hp6ParserFeed(&hp6, idleStatus + 9, sizeof(idleStatus) - 9);
    if (!hp6.sawCompletion) return NO;
    // A frame without its 0x9b terminator is resynchronised past, not accepted.
    Hp6Parser truncated = {0};
    uint8_t broken[sizeof(serialReply)];
    memcpy(broken, serialReply, sizeof(serialReply));
    broken[sizeof(broken) - 1] = 0x00;
    Hp6ParserFeed(&truncated, broken, sizeof(broken));
    if (truncated.sawSerial) return NO;

    NSString *root = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
    if (![[NSFileManager defaultManager] createDirectoryAtPath:root
                                   withIntermediateDirectories:YES attributes:nil error:nil]) return NO;
    NSString *jobPath = [root stringByAppendingPathComponent:@"job.bin"];
    NSString *requestPath = [root stringByAppendingPathComponent:@"request.json"];
    NSString *resultPath = [root stringByAppendingPathComponent:@"result.json"];
    NSData *job = [NSData dataWithBytes:(uint8_t[]){0x00, 0x63, 0x00, 0xFF} length:4];
    if (![job writeToFile:jobPath atomically:YES]) return NO;
    NSDictionary *raw = @{
        @"version": @1,
        @"id": NSUUID.UUID.UUIDString,
        @"action": @"print",
        @"name": @"PM290",
        @"parentPID": @(getpid()),
        @"jobPath": jobPath,
        @"jobBytes": @4,
        @"jobSHA256": SHA256Hex(job),
        @"resultPath": resultPath,
    };
    NSData *requestJSON = [NSJSONSerialization dataWithJSONObject:raw options:0 error:nil];
    if (![requestJSON writeToFile:requestPath atomically:YES]) return NO;
    NSDictionary *validated = nil;
    NSData *validatedJob = nil;
    NSString *message = nil;
    if (!ValidateRequest(raw, requestPath, &validated, &validatedJob, &message) || ![validatedJob isEqual:job]) return NO;
    NSMutableDictionary *bad = [raw mutableCopy];
    bad[@"jobBytes"] = @3;
    if (ValidateRequest(bad, requestPath, &validated, &validatedJob, &message)) return NO;
    bad = [raw mutableCopy];
    bad[@"jobSHA256"] = [@"0" stringByPaddingToLength:64 withString:@"0" startingAtIndex:0];
    if (ValidateRequest(bad, requestPath, &validated, &validatedJob, &message)) return NO;
    bad = [raw mutableCopy];
    bad[@"profile"] = @"hp7";
    if (ValidateRequest(bad, requestPath, &validated, &validatedJob, &message)) return NO;
    bad = [raw mutableCopy];
    bad[@"profile"] = @"hp6";
    if (!ValidateRequest(bad, requestPath, &validated, &validatedJob, &message) ||
        ![validated[@"profile"] isEqualToString:@"hp6"]) return NO;
    if (!ValidateRequest(raw, requestPath, &validated, &validatedJob, &message) ||
        ![validated[@"profile"] isEqualToString:@"pm290"]) return NO;

    NSDictionary *probe = @{
        @"version": @1,
        @"id": NSUUID.UUID.UUIDString,
        @"action": @"probe",
        @"parentPID": @(getpid()),
        @"jobBytes": @0,
        @"jobSHA256": @"",
        @"resultPath": resultPath,
    };
    if (!ValidateRequest(probe, requestPath, &validated, &validatedJob, &message) || validatedJob.length != 0) return NO;
    NSDictionary *result = ResultDictionary(probe, @"complete", 0, YES, NO, nil);
    if (![result[@"configVerified"] isEqual:@YES] || ![result[@"completion"] isEqual:@NO]) return NO;
    [[NSFileManager defaultManager] removeItemAtPath:root error:nil];
    return YES;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc == 2 && strcmp(argv[1], "--selftest") == 0) {
            if (!RunSelfTests()) {
                fprintf(stderr, "SPP_HELPER_SELFTEST_FAIL\n");
                return 1;
            }
            printf("SPP_HELPER_SELFTEST_OK\n");
            return 0;
        }

        NSString *requestPath = nil;
        for (int i = 1; i + 1 < argc; i++) {
            if (strcmp(argv[i], "--request") == 0) {
                requestPath = [NSString stringWithUTF8String:argv[i + 1]];
                break;
            }
        }
        if (!requestPath) {
            fprintf(stderr, "SPP_HELPER_ERROR usage: --request /absolute/request.json\n");
            return 2;
        }

        NSError *readError = nil;
        NSDictionary *raw = ReadJSON(requestPath, &readError);
        if (!raw) {
            fprintf(stderr, "SPP_HELPER_ERROR %s\n", readError.localizedDescription.UTF8String);
            return 1;
        }
        NSDictionary *request = nil;
        NSData *job = nil;
        NSString *validationError = nil;
        if (!ValidateRequest(raw, requestPath, &request, &job, &validationError)) {
            WriteEarlyError(raw, validationError);
            fprintf(stderr, "SPP_HELPER_ERROR %s\n", validationError.UTF8String);
            return 1;
        }

        SPPController *controller = [[SPPController alloc] initWithRequest:request job:job requestPath:requestPath];
        gController = controller;
        [controller startWatchdog];
        NSApplication *application = NSApplication.sharedApplication;
        [application setActivationPolicy:NSApplicationActivationPolicyProhibited];
        [controller performSelector:@selector(start) withObject:nil afterDelay:SPPStartDelay];
        [application run];
    }
    return 1;
}
