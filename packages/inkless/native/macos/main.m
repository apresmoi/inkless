// inkless Bluetooth helper for macOS.
//
// IOBluetooth only delivers RFCOMM data to a LaunchServices-launched app with
// an NSApplication run loop, so the inkless CLI launches this tiny background
// app and talks to it over a private Unix socket. The helper is a byte pipe:
// it opens the printer's serial channel, forwards bytes both ways and exits
// when the socket closes. Every printer protocol decision lives in the CLI.
//
// Frames: [type][uint32 big-endian length][payload]
//   from CLI:    W bytes to write, Q quit
//   to CLI:      O opened {mtu,name,address}, A write done, D printer bytes,
//                L paired devices (JSON), E error text

#import <AppKit/AppKit.h>
#import <IOBluetooth/IOBluetooth.h>
#import "../apple/InklessBLEPipe.h"
#import <errno.h>
#import <signal.h>
#import <sys/socket.h>
#import <sys/un.h>
#import <unistd.h>

static const NSTimeInterval OpenTimeout = 15.0;
static const NSUInteger MaxFrame = 16 * 1024 * 1024;

static int gSocket = -1;
static NSObject *gSocketLock;

static BOOL WriteAll(int fd, const uint8_t *bytes, size_t length) {
    while (length) {
        ssize_t n = write(fd, bytes, length);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return NO;
        bytes += n;
        length -= (size_t)n;
    }
    return YES;
}

static NSData *EncodeFrame(char type, NSData *payload) {
    NSMutableData *frame = [NSMutableData dataWithCapacity:5 + payload.length];
    uint8_t header[5] = {(uint8_t)type,
                         (uint8_t)(payload.length >> 24), (uint8_t)(payload.length >> 16),
                         (uint8_t)(payload.length >> 8), (uint8_t)payload.length};
    [frame appendBytes:header length:5];
    if (payload.length) [frame appendData:payload];
    return frame;
}

static void SendFrame(char type, NSData *payload) {
    NSData *frame = EncodeFrame(type, payload ?: [NSData data]);
    @synchronized (gSocketLock) {
        if (gSocket >= 0) WriteAll(gSocket, frame.bytes, frame.length);
    }
}

static void SendJSON(char type, id object) {
    SendFrame(type, [NSJSONSerialization dataWithJSONObject:object options:0 error:nil]);
}

static void Fail(NSString *message) {
    SendFrame('E', [message dataUsingEncoding:NSUTF8StringEncoding]);
    fprintf(stderr, "inkless helper: %s\n", message.UTF8String);
    exit(1);
}

/// Splits a byte stream into frames. Returns NO on a malformed stream.
@interface FrameReader : NSObject
@property(nonatomic, strong) NSMutableData *buffer;
- (BOOL)push:(const uint8_t *)bytes length:(size_t)length into:(NSMutableArray *)frames;
@end

@implementation FrameReader
- (instancetype)init {
    if ((self = [super init])) _buffer = [NSMutableData data];
    return self;
}

- (BOOL)push:(const uint8_t *)bytes length:(size_t)length into:(NSMutableArray *)frames {
    [self.buffer appendBytes:bytes length:length];
    NSUInteger at = 0;
    const uint8_t *b = self.buffer.bytes;
    while (self.buffer.length - at >= 5) {
        uint32_t n = ((uint32_t)b[at + 1] << 24) | ((uint32_t)b[at + 2] << 16) |
                     ((uint32_t)b[at + 3] << 8) | b[at + 4];
        if (n > MaxFrame) return NO;
        if (self.buffer.length - at - 5 < n) break;
        [frames addObject:@[@(b[at]), [NSData dataWithBytes:b + at + 5 length:n]]];
        at += 5 + n;
    }
    [self.buffer replaceBytesInRange:NSMakeRange(0, at) withBytes:NULL length:0];
    return YES;
}
@end

@protocol BytePipe <NSObject>
- (void)start;
- (void)write:(NSData *)data;
- (void)quit;
@end

@interface Pipe : NSObject <IOBluetoothRFCOMMChannelDelegate, BytePipe>
@property(nonatomic, copy) NSDictionary<NSString *, id> *options;
@property(nonatomic, strong) IOBluetoothDevice *device;
@property(nonatomic, strong) IOBluetoothRFCOMMChannel *channel;
@property(nonatomic) dispatch_queue_t writeQueue;
@property(atomic) BOOL opened;
@end

@implementation Pipe

- (IOBluetoothDevice *)selectDevice {
    NSString *address = self.options[@"address"];
    if (address.length) {
        NSString *dashed = [address stringByReplacingOccurrencesOfString:@":" withString:@"-"];
        IOBluetoothDevice *device = [IOBluetoothDevice deviceWithAddressString:dashed];
        if (!device) Fail(@"that Bluetooth address is not a device");
        if (!device.isPaired && [self.options[@"requirePaired"] boolValue]) {
            Fail(@"that Bluetooth device is not paired; pair it in System Settings");
        }
        return device;
    }
    NSString *wanted = self.options[@"name"];
    NSMutableArray<IOBluetoothDevice *> *matches = [NSMutableArray array];
    for (IOBluetoothDevice *device in IOBluetoothDevice.pairedDevices) {
        if ([device.name ?: @"" rangeOfString:wanted options:NSCaseInsensitiveSearch].location != NSNotFound) {
            [matches addObject:device];
        }
    }
    if (matches.count != 1) {
        Fail(matches.count == 0
             ? [NSString stringWithFormat:@"no paired Bluetooth device matches %@; pair it or pass --address", wanted]
             : [NSString stringWithFormat:@"several paired devices match %@; pass --address", wanted]);
    }
    return matches.firstObject;
}

- (void)start {
    self.device = [self selectDevice];
    if ([self.options[@"openBaseband"] boolValue] && !self.device.isConnected) {
        // Some printers (HP6-C) refuse RFCOMM, and their SDP query hangs,
        // until the baseband connection is up.
        IOReturn r = [self.device openConnection];
        if (r != kIOReturnSuccess) Fail([NSString stringWithFormat:@"could not open the Bluetooth connection (0x%08x)", r]);
    }
    BluetoothRFCOMMChannelID channelID = 1;
    IOBluetoothSDPServiceRecord *record = [self.device getServiceRecordForUUID:[IOBluetoothSDPUUID uuid16:0x1101]];
    BluetoothRFCOMMChannelID cached = 0;
    if (record && [record getRFCOMMChannelID:&cached] == kIOReturnSuccess && cached) channelID = cached;

    IOBluetoothRFCOMMChannel *channel = nil;
    IOReturn r = [self.device openRFCOMMChannelSync:&channel withChannelID:channelID delegate:self];
    self.channel = channel;
    if (r != kIOReturnSuccess && !channel.isOpen) {
        Fail([NSString stringWithFormat:@"the printer's serial channel did not open (0x%08x); is it on and free?", r]);
    }
    [self performSelector:@selector(openTimedOut) withObject:nil afterDelay:OpenTimeout];
    [self checkOpen];
}

- (void)checkOpen {
    if (self.opened || !self.channel.isOpen) return;
    self.opened = YES;
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(openTimedOut) object:nil];
    SendJSON('O', @{
        @"mtu": @([self.channel getMTU]),
        @"name": self.device.name ?: @"",
        @"address": [self.device.addressString stringByReplacingOccurrencesOfString:@"-" withString:@":"] ?: @"",
    });
}

- (void)openTimedOut {
    if (!self.opened) Fail(@"the printer's serial channel did not open in time");
}

- (void)write:(NSData *)data {
    dispatch_async(self.writeQueue, ^{
        NSUInteger mtu = MAX((NSUInteger)1, MIN((NSUInteger)1024, (NSUInteger)[self.channel getMTU]));
        const uint8_t *bytes = data.bytes;
        for (NSUInteger offset = 0; offset < data.length;) {
            NSUInteger count = MIN(mtu, data.length - offset);
            IOReturn r = [self.channel writeSync:(void *)(bytes + offset) length:(UInt16)count];
            if (r != kIOReturnSuccess) {
                Fail([NSString stringWithFormat:@"write failed after %lu bytes (0x%08x)", (unsigned long)offset, r]);
            }
            offset += count;
        }
        SendFrame('A', nil);
    });
}

- (void)quit {
    [self.channel closeChannel];
    [self.device closeConnection];
    exit(0);
}

- (void)rfcommChannelOpenComplete:(IOBluetoothRFCOMMChannel *)channel status:(IOReturn)error {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (error != kIOReturnSuccess) Fail([NSString stringWithFormat:@"serial channel open failed (0x%08x)", error]);
        self.channel = channel ?: self.channel;
        [self checkOpen];
    });
}

- (void)rfcommChannelData:(IOBluetoothRFCOMMChannel *)channel data:(void *)bytes length:(size_t)length {
    SendFrame('D', [NSData dataWithBytes:bytes length:length]);
}

- (void)rfcommChannelClosed:(IOBluetoothRFCOMMChannel *)channel {
    dispatch_async(dispatch_get_main_queue(), ^{ Fail(@"the printer closed the connection"); });
}
@end

@interface BLEAdapter : NSObject <BytePipe>
@property(nonatomic, copy) NSDictionary<NSString *, id> *options;
@property(nonatomic, strong) InklessBLEPipe *ble;
@end

@implementation BLEAdapter
- (void)start {
    InklessBLEOptions *opts = [InklessBLEOptions new];
    opts.name = self.options[@"name"];
    opts.address = self.options[@"address"];
    self.ble = [[InklessBLEPipe alloc] initWithOptions:opts];
    self.ble.onOpen = ^(NSUInteger mtu, NSString *name, NSString *address) {
        SendJSON('O', @{
            @"mtu": @(mtu),
            @"name": name ?: @"",
            @"address": address ?: @"",
        });
    };
    self.ble.onData = ^(NSData *bytes) {
        SendFrame('D', bytes);
    };
    self.ble.onError = ^(NSString *message) {
        Fail(message);
    };
    [self.ble open];
}

- (void)write:(NSData *)data {
    [self.ble write:data completion:^(NSError * _Nullable error) {
        if (error) Fail(error.localizedDescription ?: @"BLE write failed");
        else SendFrame('A', nil);
    }];
}

- (void)quit {
    [self.ble close];
    exit(0);
}
@end

static void ReadLoop(id<BytePipe> pipe) {
    FrameReader *reader = [FrameReader new];
    uint8_t buffer[65536];
    for (;;) {
        ssize_t n = read(gSocket, buffer, sizeof(buffer));
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;  // the CLI went away: release the printer
        NSMutableArray *frames = [NSMutableArray array];
        if (![reader push:buffer length:(size_t)n into:frames]) break;
        for (NSArray *frame in frames) {
            char type = (char)[frame[0] intValue];
            if (type == 'W') [pipe write:frame[1]];
            else if (type == 'Q') break;
        }
    }
    dispatch_async(dispatch_get_main_queue(), ^{ [pipe quit]; });
}

static void WatchParent(pid_t parent) {
    [NSThread detachNewThreadWithBlock:^{
        while (kill(parent, 0) == 0 || errno == EPERM) sleep(1);
        _Exit(1);
    }];
}

static int ConnectSocket(NSString *path) {
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    struct sockaddr_un addr = {0};
    addr.sun_family = AF_UNIX;
    if (fd < 0 || path.length >= sizeof(addr.sun_path)) return -1;
    strncpy(addr.sun_path, path.fileSystemRepresentation, sizeof(addr.sun_path) - 1);
    if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        close(fd);
        return -1;
    }
    return fd;
}

static BOOL SelfTest(void) {
    NSData *payload = [@"hello" dataUsingEncoding:NSUTF8StringEncoding];
    NSMutableData *stream = [NSMutableData dataWithData:EncodeFrame('W', payload)];
    [stream appendData:EncodeFrame('Q', [NSData data])];
    FrameReader *reader = [FrameReader new];
    NSMutableArray *frames = [NSMutableArray array];
    // Split across reads, including inside a header.
    if (![reader push:stream.bytes length:3 into:frames] || frames.count != 0) return NO;
    if (![reader push:(const uint8_t *)stream.bytes + 3 length:stream.length - 3 into:frames]) return NO;
    if (frames.count != 2 || [frames[0][0] intValue] != 'W' || ![frames[0][1] isEqual:payload]) return NO;
    if ([frames[1][0] intValue] != 'Q' || [frames[1][1] length] != 0) return NO;
    uint8_t oversized[5] = {'W', 0xFF, 0xFF, 0xFF, 0xFF};
    if ([[FrameReader new] push:oversized length:5 into:frames]) return NO;
    return InklessBLERunSelfTest();
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc == 2 && strcmp(argv[1], "--selftest") == 0) {
            BOOL ok = SelfTest();
            printf(ok ? "HELPER_SELFTEST_OK\n" : "HELPER_SELFTEST_FAIL\n");
            return ok ? 0 : 1;
        }
        signal(SIGPIPE, SIG_IGN);
        gSocketLock = [NSObject new];
        NSMutableDictionary *options = [NSMutableDictionary dictionary];
        NSString *socketPath = nil;
        pid_t parent = 0;
        BOOL list = NO;
        BOOL useBLE = NO;
        for (int i = 1; i < argc; i++) {
            NSString *arg = @(argv[i]);
            NSString *value = i + 1 < argc ? @(argv[i + 1]) : nil;
            if ([arg isEqualToString:@"--socket"] && value) { socketPath = value; i++; }
            else if ([arg isEqualToString:@"--parent"] && value) { parent = (pid_t)value.intValue; i++; }
            else if ([arg isEqualToString:@"--address"] && value) { options[@"address"] = value; i++; }
            else if ([arg isEqualToString:@"--name"] && value) { options[@"name"] = value; i++; }
            else if ([arg isEqualToString:@"--require-paired"]) options[@"requirePaired"] = @YES;
            else if ([arg isEqualToString:@"--open-baseband"]) options[@"openBaseband"] = @YES;
            else if ([arg isEqualToString:@"--ble"]) useBLE = YES;
            else if ([arg isEqualToString:@"--list"]) list = YES;
        }
        if (!socketPath || (gSocket = ConnectSocket(socketPath)) < 0) {
            fprintf(stderr, "inkless helper: needs --socket from the inkless CLI\n");
            return 2;
        }
        if (parent > 1) WatchParent(parent);
        if (list) {
            if (useBLE) {
                NSApplication *app = NSApplication.sharedApplication;
                [app setActivationPolicy:NSApplicationActivationPolicyProhibited];
                dispatch_async(dispatch_get_main_queue(), ^{
                    [InklessBLEPipe scanWithTimeout:4.0 completion:^(NSArray<NSDictionary<NSString *, id> *> *devices, NSString * _Nullable error) {
                        if (error) Fail(error);
                        SendJSON('L', devices);
                        exit(0);
                    }];
                });
                [app run];
                return 0;
            }
            NSMutableArray *devices = [NSMutableArray array];
            for (IOBluetoothDevice *device in IOBluetoothDevice.pairedDevices) {
                [devices addObject:@{
                    @"name": device.name ?: @"",
                    @"address": [device.addressString stringByReplacingOccurrencesOfString:@"-" withString:@":"] ?: @"",
                    @"connected": @(device.isConnected),
                }];
            }
            SendJSON('L', devices);
            return 0;
        }
        if (!options[@"address"] && !options[@"name"]) Fail(@"pass --address or --name");

        id<BytePipe> pipe = nil;
        if (useBLE) {
            BLEAdapter *adapter = [BLEAdapter new];
            adapter.options = options;
            pipe = adapter;
        } else {
            Pipe *spp = [Pipe new];
            spp.options = options;
            spp.writeQueue = dispatch_queue_create("inkless.bluetooth.write", DISPATCH_QUEUE_SERIAL);
            pipe = spp;
        }
        [NSThread detachNewThreadWithBlock:^{ ReadLoop(pipe); }];
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyProhibited];
        [(NSObject *)pipe performSelector:@selector(start) withObject:nil afterDelay:0.1];
        [app run];
    }
    return 1;
}
