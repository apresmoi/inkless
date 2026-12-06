// Shared CoreBluetooth BLE byte pipe for macOS and iOS.
//
// Keeps all printer protocol logic (TSPL, HP6-C framing, handshakes,
// completion) in the shared JS core. This class is a dumb byte pipe:
// open -> write / onData -> close.
//
// Compiles cleanly on both macOS 13+ and iOS 13+ with Foundation and
// CoreBluetooth only (no AppKit or UIKit).

#import <CoreBluetooth/CoreBluetooth.h>
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface InklessBLEOptions : NSObject
/// Case-insensitive substring to match against the peripheral's advertised name.
@property(nonatomic, copy, nullable) NSString *name;
/// Optional Bluetooth MAC address (aa:bb:cc:dd:ee:ff) matched against
/// manufacturer data bytes advertised by PM290 and HP6-C.
@property(nonatomic, copy, nullable) NSString *address;
/// GATT service UUID (default "FF00").
@property(nonatomic, copy) NSString *serviceUUID;
/// GATT write characteristic UUID (default "FF02").
@property(nonatomic, copy) NSString *writeUUID;
/// GATT notify characteristic UUID for printer replies (default "FF01").
@property(nonatomic, copy) NSString *notifyUUID;
/// Optional GATT flow-control notify UUID (default "FF03").
@property(nonatomic, copy, nullable) NSString *flowUUID;
/// Minimum interval in milliseconds between consecutive BLE write packets (default 12).
@property(nonatomic) NSUInteger paceMs;
/// Connection and discovery timeout in seconds (default 15).
@property(nonatomic) NSTimeInterval timeoutSeconds;
@end

@interface InklessBLEPipe : NSObject <CBCentralManagerDelegate, CBPeripheralDelegate>

@property(nonatomic, copy, nullable) void (^onOpen)(NSUInteger mtu, NSString *name, NSString *address);
@property(nonatomic, copy, nullable) void (^onData)(NSData *bytes);
@property(nonatomic, copy, nullable) void (^onError)(NSString *message);

- (instancetype)initWithOptions:(InklessBLEOptions *)options NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;

/// Scan, connect, discover FF00/FF02/FF01/FF03, and call onOpen when ready.
- (void)open;

/// Queue bytes for paced writeWithoutResponse delivery. Calls completion on the
/// main queue once every byte in data has been handed to CoreBluetooth.
- (void)write:(NSData *)data completion:(nullable void (^)(NSError * _Nullable error))completion;

/// Stop scanning, disconnect the peripheral, and release callbacks.
- (void)close;

/// Scan nearby BLE peripherals for `seconds` and return an array of dictionaries:
/// { @"name", @"address", @"id", @"rssi", @"services" }.
+ (void)scanWithTimeout:(NSTimeInterval)seconds
             completion:(void (^)(NSArray<NSDictionary<NSString *, id> *> *devices, NSString * _Nullable error))completion;

@end

/// Parse an FF03 flow-control notification:
///   01 <credits>      -> *outCredits = credits
///   02 <lo> <hi>      -> *outChunkSize = lo | (hi << 8)
/// Returns YES if the frame matched either format.
BOOL InklessBLEParseFlowFrame(NSData *frame, NSUInteger * _Nullable outChunkSize, NSUInteger * _Nullable outCredits);

/// Extract a colon-separated lowercase MAC address from manufacturer data when
/// it ends with a 6-byte device address (6 bytes for PM290, 8 bytes with
/// 2-byte company prefix for HP6-C). Returns nil otherwise.
NSString * _Nullable InklessBLEFormatMfgAddress(NSData * _Nullable mfgData);

/// Check whether an advertised peripheral matches wantedName or wantedAddress.
BOOL InklessBLEMatchesDevice(NSString * _Nullable name,
                             NSData * _Nullable mfgData,
                             NSString * _Nullable wantedName,
                             NSString * _Nullable wantedAddress);

/// Run pure unit tests for flow-frame parsing, address extraction, and matching.
BOOL InklessBLERunSelfTest(void);

NS_ASSUME_NONNULL_END
