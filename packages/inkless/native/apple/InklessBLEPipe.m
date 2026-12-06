// Shared CoreBluetooth BLE byte pipe for macOS and iOS.
//
// Verified against PM290 and HP6-C hardware:
// - Both printers expose service FF00 with write characteristic FF02
//   (writeWithoutResponse), reply notify FF01, and flow-control notify FF03.
// - No Jieli RCSP authentication or NUL scrubbing is needed on FF02.
// - FF03 reports the firmware's per-packet limit as `02 <lo> <hi>`:
//   127 bytes on PM290, 192 bytes on HP6-C.
// - Writes are split to <= min(reportedChunkSize, maximumWriteValueLength) and
//   paced (default 12 ms) while respecting canSendWriteWithoutResponse.

#import "InklessBLEPipe.h"
#import <time.h>

static const NSUInteger kDefaultChunkCap = 127;
static const NSUInteger kDefaultPaceMs = 12;
static const NSTimeInterval kFlowInitWaitSeconds = 1.0;

static uint64_t MonotonicNowMs(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)ts.tv_nsec / 1000000ULL;
}

static NSString *NormalizeMAC(NSString *address) {
    return [[address stringByReplacingOccurrencesOfString:@"-" withString:@":"] lowercaseString];
}

BOOL InklessBLEParseFlowFrame(NSData *frame, NSUInteger * _Nullable outChunkSize, NSUInteger * _Nullable outCredits) {
    const uint8_t *b = frame.bytes;
    if (frame.length == 2 && b[0] == 0x01) {
        if (outCredits) *outCredits = (NSUInteger)b[1];
        return YES;
    }
    if (frame.length == 3 && b[0] == 0x02) {
        NSUInteger sz = (NSUInteger)b[1] | ((NSUInteger)b[2] << 8);
        if (sz >= 20) {
            if (outChunkSize) *outChunkSize = sz;
            return YES;
        }
    }
    return NO;
}

NSString * _Nullable InklessBLEFormatMfgAddress(NSData * _Nullable mfgData) {
    if (!mfgData) return nil;
    // PM290 advertises its 6-byte Classic MAC directly (82a73502f3e2).
    // HP6-C advertises 2 zero prefix bytes + its 6-byte MAC (00000302f95ed323).
    if (mfgData.length != 6 && mfgData.length != 8) return nil;
    const uint8_t *b = (const uint8_t *)mfgData.bytes + (mfgData.length - 6);
    return [NSString stringWithFormat:@"%02x:%02x:%02x:%02x:%02x:%02x",
            b[0], b[1], b[2], b[3], b[4], b[5]];
}

BOOL InklessBLEMatchesDevice(NSString * _Nullable name,
                             NSData * _Nullable mfgData,
                             NSString * _Nullable wantedName,
                             NSString * _Nullable wantedAddress) {
    if (wantedAddress.length > 0) {
        NSString *advAddr = InklessBLEFormatMfgAddress(mfgData);
        if (advAddr.length > 0 && [NormalizeMAC(advAddr) isEqualToString:NormalizeMAC(wantedAddress)]) {
            return YES;
        }
        return NO;
    }
    if (wantedName.length > 0 && name.length > 0) {
        return [name rangeOfString:wantedName options:NSCaseInsensitiveSearch].location != NSNotFound;
    }
    return NO;
}

@implementation InklessBLEOptions
- (instancetype)init {
    if ((self = [super init])) {
        _serviceUUID = @"FF00";
        _writeUUID = @"FF02";
        _notifyUUID = @"FF01";
        _flowUUID = @"FF03";
        _paceMs = kDefaultPaceMs;
        _timeoutSeconds = 15.0;
    }
    return self;
}
@end

@interface InklessBLEWriteItem : NSObject
@property(nonatomic, strong) NSData *data;
@property(nonatomic) NSUInteger offset;
@property(nonatomic, copy, nullable) void (^completion)(NSError * _Nullable error);
@end

@implementation InklessBLEWriteItem
@end

@interface InklessBLEPipe ()
@property(nonatomic, strong) InklessBLEOptions *options;
@property(nonatomic, strong, nullable) CBCentralManager *central;
@property(nonatomic, strong, nullable) CBPeripheral *peripheral;
@property(nonatomic, strong, nullable) CBCharacteristic *writeChar;
@property(nonatomic, strong, nullable) CBCharacteristic *notifyChar;
@property(nonatomic, strong, nullable) CBCharacteristic *flowChar;
@property(nonatomic, copy) NSString *deviceName;
@property(nonatomic, copy) NSString *deviceAddress;
@property(nonatomic) NSUInteger chunkSize;
@property(nonatomic) NSInteger pendingSubscribes;
@property(nonatomic) BOOL opened;
@property(nonatomic) BOOL closed;
@property(nonatomic) BOOL waitingForFlowInit;
@property(nonatomic, strong) NSMutableArray<InklessBLEWriteItem *> *writeQueue;
@property(nonatomic) BOOL paceScheduled;
@property(nonatomic) uint64_t lastWriteMs;
@end

@interface InklessBLEScanner : NSObject <CBCentralManagerDelegate>
@property(nonatomic, strong) CBCentralManager *central;
@property(nonatomic, strong) NSMutableDictionary<NSUUID *, NSDictionary<NSString *, id> *> *found;
@property(nonatomic, copy, nullable) void (^completion)(NSArray<NSDictionary<NSString *, id> *> *, NSString * _Nullable);
@property(nonatomic) NSTimeInterval timeout;
@property(nonatomic) BOOL finished;
@end

@implementation InklessBLEScanner

static NSMutableSet<InklessBLEScanner *> *gActiveScanners;

- (void)start {
    self.found = [NSMutableDictionary dictionary];
    self.central = [[CBCentralManager alloc] initWithDelegate:self queue:dispatch_get_main_queue()];
}

- (void)finishWithError:(nullable NSString *)error {
    if (self.finished) return;
    self.finished = YES;
    if (self.central.state == CBManagerStatePoweredOn) [self.central stopScan];
    self.central.delegate = nil;
    NSArray<NSDictionary<NSString *, id> *> *sorted = [self.found.allValues sortedArrayUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
        return [b[@"rssi"] compare:a[@"rssi"]];
    }];
    void (^cb)(NSArray<NSDictionary<NSString *, id> *> *, NSString * _Nullable) = self.completion;
    self.completion = nil;
    [gActiveScanners removeObject:self];
    if (cb) cb(sorted, error);
}

- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
    if (self.finished) return;
    if (central.state == CBManagerStatePoweredOn) {
        [central scanForPeripheralsWithServices:nil
                                        options:@{CBCentralManagerScanOptionAllowDuplicatesKey: @NO}];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(self.timeout * (double)NSEC_PER_SEC)),
                       dispatch_get_main_queue(), ^{
            [self finishWithError:nil];
        });
    } else if (central.state == CBManagerStatePoweredOff) {
        [self finishWithError:@"Bluetooth is turned off"];
    } else if (central.state == CBManagerStateUnauthorized) {
        [self finishWithError:@"Bluetooth permission is denied"];
    } else if (central.state == CBManagerStateUnsupported) {
        [self finishWithError:@"Bluetooth Low Energy is not supported"];
    }
}

- (void)centralManager:(CBCentralManager *)central
 didDiscoverPeripheral:(CBPeripheral *)peripheral
     advertisementData:(NSDictionary<NSString *, id> *)advertisementData
                  RSSI:(NSNumber *)RSSI {
    (void)central;
    NSString *name = advertisementData[CBAdvertisementDataLocalNameKey] ?: peripheral.name ?: @"";
    if (name.length == 0) return;
    NSData *mfg = advertisementData[CBAdvertisementDataManufacturerDataKey];
    NSString *addr = InklessBLEFormatMfgAddress(mfg) ?: peripheral.identifier.UUIDString;
    NSMutableArray<NSString *> *svcs = [NSMutableArray array];
    for (CBUUID *u in advertisementData[CBAdvertisementDataServiceUUIDsKey] ?: @[]) {
        [svcs addObject:u.UUIDString];
    }
    self.found[peripheral.identifier] = @{
        @"name": name,
        @"address": addr,
        @"id": peripheral.identifier.UUIDString,
        @"rssi": RSSI,
        @"services": svcs,
        @"connected": @NO,
    };
}
@end

@implementation InklessBLEPipe

- (instancetype)initWithOptions:(InklessBLEOptions *)options {
    if ((self = [super init])) {
        _options = options;
        _deviceName = @"";
        _deviceAddress = @"";
        _chunkSize = kDefaultChunkCap;
        _writeQueue = [NSMutableArray array];
    }
    return self;
}

- (void)open {
    self.closed = NO;
    self.opened = NO;
    self.waitingForFlowInit = NO;
    self.central = [[CBCentralManager alloc] initWithDelegate:self queue:dispatch_get_main_queue()];
    __weak typeof(self) weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(self.options.timeoutSeconds * (double)NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{
        __strong typeof(self) strongSelf = weakSelf;
        if (!strongSelf || strongSelf.closed || strongSelf.opened) return;
        NSString *what = strongSelf.peripheral ? @"the printer's BLE service did not open in time"
                                               : @"no nearby BLE printer matched; is it on and free?";
        [strongSelf failWithMessage:what];
    });
}

- (void)failWithMessage:(NSString *)message {
    if (self.closed) return;
    void (^errCb)(NSString *) = self.onError;
    NSError *err = [NSError errorWithDomain:@"InklessBLE" code:1 userInfo:@{NSLocalizedDescriptionKey: message}];
    NSArray<InklessBLEWriteItem *> *pending = [self.writeQueue copy];
    [self.writeQueue removeAllObjects];
    [self close];
    for (InklessBLEWriteItem *item in pending) {
        if (item.completion) item.completion(err);
    }
    if (errCb) errCb(message);
}

- (void)close {
    if (self.closed) return;
    self.closed = YES;
    self.onOpen = nil;
    self.onData = nil;
    self.onError = nil;
    if (self.central) {
        if (self.central.state == CBManagerStatePoweredOn) {
            [self.central stopScan];
        }
        if (self.peripheral) {
            self.peripheral.delegate = nil;
            [self.central cancelPeripheralConnection:self.peripheral];
        }
        self.central.delegate = nil;
    }
    self.peripheral = nil;
    self.writeChar = nil;
    self.notifyChar = nil;
    self.flowChar = nil;
}

- (void)finishOpenIfReady {
    if (self.closed || self.opened) return;
    self.opened = YES;
    self.waitingForFlowInit = NO;
    if (self.onOpen) {
        self.onOpen(self.chunkSize, self.deviceName, self.deviceAddress);
    }
}

- (void)write:(NSData *)data completion:(nullable void (^)(NSError * _Nullable error))completion {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self.closed || !self.opened || !self.peripheral || !self.writeChar) {
            if (completion) {
                NSError *err = [NSError errorWithDomain:@"InklessBLE"
                                                   code:2
                                               userInfo:@{NSLocalizedDescriptionKey: @"BLE pipe is not open"}];
                completion(err);
            }
            return;
        }
        if (data.length == 0) {
            if (completion) completion(nil);
            return;
        }
        InklessBLEWriteItem *item = [InklessBLEWriteItem new];
        item.data = [data copy];
        item.offset = 0;
        item.completion = completion;
        [self.writeQueue addObject:item];
        [self drainWriteQueue];
    });
}

- (void)drainWriteQueue {
    if (self.closed || !self.opened || self.paceScheduled || self.writeQueue.count == 0) return;
    if (!self.peripheral.canSendWriteWithoutResponse) {
        // CoreBluetooth will call peripheralIsReadyToSendWriteWithoutResponse:.
        return;
    }
    uint64_t now = MonotonicNowMs();
    if (self.lastWriteMs > 0 && self.options.paceMs > 0) {
        uint64_t elapsed = now >= self.lastWriteMs ? (now - self.lastWriteMs) : 0;
        if (elapsed < self.options.paceMs) {
            uint64_t waitMs = self.options.paceMs - elapsed;
            self.paceScheduled = YES;
            __weak typeof(self) weakSelf = self;
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(waitMs * NSEC_PER_MSEC)),
                           dispatch_get_main_queue(), ^{
                __strong typeof(self) strongSelf = weakSelf;
                if (!strongSelf) return;
                strongSelf.paceScheduled = NO;
                [strongSelf drainWriteQueue];
            });
            return;
        }
    }

    InklessBLEWriteItem *item = self.writeQueue.firstObject;
    NSUInteger remaining = item.data.length - item.offset;
    NSUInteger mtuNR = [self.peripheral maximumWriteValueLengthForType:CBCharacteristicWriteWithoutResponse];
    NSUInteger limit = MAX((NSUInteger)20, MIN(self.chunkSize, mtuNR));
    NSUInteger count = MIN(limit, remaining);
    NSData *chunk = [item.data subdataWithRange:NSMakeRange(item.offset, count)];
    item.offset += count;
    self.lastWriteMs = MonotonicNowMs();
    [self.peripheral writeValue:chunk
              forCharacteristic:self.writeChar
                           type:CBCharacteristicWriteWithoutResponse];

    if (item.offset >= item.data.length) {
        [self.writeQueue removeObjectAtIndex:0];
        if (item.completion) item.completion(nil);
    }
    if (self.writeQueue.count > 0) {
        [self drainWriteQueue];
    }
}

#pragma mark - CBCentralManagerDelegate

- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
    if (self.closed) return;
    if (central.state == CBManagerStatePoweredOn) {
        [central scanForPeripheralsWithServices:nil
                                        options:@{CBCentralManagerScanOptionAllowDuplicatesKey: @NO}];
    } else if (central.state == CBManagerStatePoweredOff) {
        [self failWithMessage:@"Bluetooth is turned off"];
    } else if (central.state == CBManagerStateUnauthorized) {
        [self failWithMessage:@"Bluetooth permission is denied; allow it in System Settings"];
    } else if (central.state == CBManagerStateUnsupported) {
        [self failWithMessage:@"Bluetooth Low Energy is not supported on this device"];
    }
}

- (void)centralManager:(CBCentralManager *)central
 didDiscoverPeripheral:(CBPeripheral *)peripheral
     advertisementData:(NSDictionary<NSString *, id> *)advertisementData
                  RSSI:(NSNumber *)RSSI {
    (void)RSSI;
    if (self.closed || self.peripheral) return;
    NSString *name = advertisementData[CBAdvertisementDataLocalNameKey] ?: peripheral.name ?: @"";
    NSData *mfg = advertisementData[CBAdvertisementDataManufacturerDataKey];
    if (!InklessBLEMatchesDevice(name, mfg, self.options.name, self.options.address)) return;
    self.peripheral = peripheral;
    self.deviceName = name;
    self.deviceAddress = InklessBLEFormatMfgAddress(mfg) ?: peripheral.identifier.UUIDString;
    [central stopScan];
    peripheral.delegate = self;
    [central connectPeripheral:peripheral options:nil];
}

- (void)centralManager:(CBCentralManager *)central didConnectPeripheral:(CBPeripheral *)peripheral {
    (void)central;
    if (self.closed) return;
    [peripheral discoverServices:@[[CBUUID UUIDWithString:self.options.serviceUUID]]];
}

- (void)centralManager:(CBCentralManager *)central
didFailToConnectPeripheral:(CBPeripheral *)peripheral
                 error:(nullable NSError *)error {
    (void)central;
    (void)peripheral;
    [self failWithMessage:[NSString stringWithFormat:@"BLE connect failed: %@",
                           error.localizedDescription ?: @"unknown error"]];
}

- (void)centralManager:(CBCentralManager *)central
didDisconnectPeripheral:(CBPeripheral *)peripheral
                 error:(nullable NSError *)error {
    (void)central;
    (void)peripheral;
    if (self.closed) return;
    NSString *msg = error ? [NSString stringWithFormat:@"the printer closed the BLE connection (%@)", error.localizedDescription]
                          : @"the printer closed the BLE connection";
    [self failWithMessage:msg];
}

#pragma mark - CBPeripheralDelegate

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverServices:(nullable NSError *)error {
    if (self.closed) return;
    if (error || peripheral.services.count == 0) {
        [self failWithMessage:[NSString stringWithFormat:@"BLE service %@ not found on printer",
                               self.options.serviceUUID]];
        return;
    }
    for (CBService *service in peripheral.services) {
        if ([service.UUID.UUIDString.uppercaseString isEqualToString:self.options.serviceUUID.uppercaseString]) {
            [peripheral discoverCharacteristics:nil forService:service];
            return;
        }
    }
    [self failWithMessage:[NSString stringWithFormat:@"BLE service %@ not found on printer",
                           self.options.serviceUUID]];
}

- (void)peripheral:(CBPeripheral *)peripheral
didDiscoverCharacteristicsForService:(CBService *)service
             error:(nullable NSError *)error {
    if (self.closed) return;
    if (error) {
        [self failWithMessage:[NSString stringWithFormat:@"BLE characteristic discovery failed: %@",
                               error.localizedDescription]];
        return;
    }
    NSString *wUUID = self.options.writeUUID.uppercaseString;
    NSString *nUUID = self.options.notifyUUID.uppercaseString;
    NSString *fUUID = self.options.flowUUID.uppercaseString;
    for (CBCharacteristic *ch in service.characteristics) {
        NSString *u = ch.UUID.UUIDString.uppercaseString;
        if ([u isEqualToString:wUUID]) self.writeChar = ch;
        else if ([u isEqualToString:nUUID]) self.notifyChar = ch;
        else if (fUUID.length && [u isEqualToString:fUUID]) self.flowChar = ch;
    }
    if (!self.writeChar || !self.notifyChar) {
        [self failWithMessage:@"printer is missing BLE write or notify characteristic"];
        return;
    }
    NSUInteger mtuNR = [peripheral maximumWriteValueLengthForType:CBCharacteristicWriteWithoutResponse];
    self.chunkSize = MAX((NSUInteger)20, MIN(kDefaultChunkCap, mtuNR));

    NSMutableArray<CBCharacteristic *> *subs = [NSMutableArray arrayWithObject:self.notifyChar];
    if (self.flowChar) [subs addObject:self.flowChar];
    self.pendingSubscribes = (NSInteger)subs.count;
    for (CBCharacteristic *ch in subs) {
        [peripheral setNotifyValue:YES forCharacteristic:ch];
    }
}

- (void)peripheral:(CBPeripheral *)peripheral
didUpdateNotificationStateForCharacteristic:(CBCharacteristic *)characteristic
             error:(nullable NSError *)error {
    (void)peripheral;
    if (self.closed) return;
    if (error) {
        [self failWithMessage:[NSString stringWithFormat:@"failed to enable BLE notifications on %@: %@",
                               characteristic.UUID.UUIDString, error.localizedDescription]];
        return;
    }
    self.pendingSubscribes--;
    if (self.pendingSubscribes <= 0 && !self.opened && !self.waitingForFlowInit) {
        self.waitingForFlowInit = YES;
        // Wait briefly for FF03 to announce the firmware's packet size (02 lo hi)
        // and for PM290's BLE UART to finish warming up.
        __weak typeof(self) weakSelf = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kFlowInitWaitSeconds * (double)NSEC_PER_SEC)),
                       dispatch_get_main_queue(), ^{
            __strong typeof(self) strongSelf = weakSelf;
            if (strongSelf) [strongSelf finishOpenIfReady];
        });
    }
}

- (void)peripheral:(CBPeripheral *)peripheral
didUpdateValueForCharacteristic:(CBCharacteristic *)characteristic
             error:(nullable NSError *)error {
    if (self.closed || error || !characteristic.value.length) return;
    if (self.flowChar && [characteristic.UUID isEqual:self.flowChar.UUID]) {
        NSUInteger announcedChunk = 0;
        NSUInteger credits = 0;
        if (InklessBLEParseFlowFrame(characteristic.value, &announcedChunk, &credits)) {
            if (announcedChunk >= 20) {
                NSUInteger mtuNR = [peripheral maximumWriteValueLengthForType:CBCharacteristicWriteWithoutResponse];
                self.chunkSize = MIN(announcedChunk, mtuNR);
                if (self.waitingForFlowInit) {
                    [self finishOpenIfReady];
                }
            }
        }
        return;
    }
    if (self.notifyChar && [characteristic.UUID isEqual:self.notifyChar.UUID]) {
        if (self.onData) self.onData(characteristic.value);
    }
}

- (void)peripheralIsReadyToSendWriteWithoutResponse:(CBPeripheral *)peripheral {
    (void)peripheral;
    [self drainWriteQueue];
}

#pragma mark - Scan helper

+ (void)scanWithTimeout:(NSTimeInterval)seconds
             completion:(void (^)(NSArray<NSDictionary<NSString *, id> *> *devices, NSString * _Nullable error))completion {
    if (!gActiveScanners) gActiveScanners = [NSMutableSet set];
    InklessBLEScanner *scanner = [InklessBLEScanner new];
    scanner.timeout = seconds;
    scanner.completion = completion;
    [gActiveScanners addObject:scanner];
    [scanner start];
}

@end

BOOL InklessBLERunSelfTest(void) {
    NSUInteger chunk = 0, credits = 0;
    uint8_t pm290Mtu[3] = {0x02, 0x7f, 0x00};
    if (!InklessBLEParseFlowFrame([NSData dataWithBytes:pm290Mtu length:3], &chunk, &credits) || chunk != 127) return NO;
    uint8_t hp6Mtu[3] = {0x02, 0xc0, 0x00};
    if (!InklessBLEParseFlowFrame([NSData dataWithBytes:hp6Mtu length:3], &chunk, &credits) || chunk != 192) return NO;
    uint8_t creditPkt[2] = {0x01, 0x07};
    if (!InklessBLEParseFlowFrame([NSData dataWithBytes:creditPkt length:2], &chunk, &credits) || credits != 7) return NO;
    uint8_t bogus[3] = {0x02, 0x05, 0x00};
    if (InklessBLEParseFlowFrame([NSData dataWithBytes:bogus length:3], &chunk, &credits)) return NO;

    uint8_t pmMfg[6] = {0x82, 0xa7, 0x35, 0x02, 0xf3, 0xe2};
    NSData *pmData = [NSData dataWithBytes:pmMfg length:6];
    if (![InklessBLEFormatMfgAddress(pmData) isEqualToString:@"82:a7:35:02:f3:e2"]) return NO;

    uint8_t hpMfg[8] = {0x00, 0x00, 0x03, 0x02, 0xf9, 0x5e, 0xd3, 0x23};
    NSData *hpData = [NSData dataWithBytes:hpMfg length:8];
    if (![InklessBLEFormatMfgAddress(hpData) isEqualToString:@"03:02:f9:5e:d3:23"]) return NO;

    if (!InklessBLEMatchesDevice(@"PM290", pmData, @"pm290", nil)) return NO;
    if (!InklessBLEMatchesDevice(@"PM290", pmData, nil, @"82:A7:35:02:F3:E2")) return NO;
    if (InklessBLEMatchesDevice(@"PM290", pmData, nil, @"03:02:f9:5e:d3:23")) return NO;
    if (!InklessBLEMatchesDevice(@"HP6-C", hpData, @"HP6", nil)) return NO;
    if (!InklessBLEMatchesDevice(@"HP6-C", hpData, nil, @"03-02-f9-5e-d3-23")) return NO;
    return YES;
}
