import CoreBluetooth
import Foundation

final class BLE: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private var central: CBCentralManager!
    private var scanHits: [UUID: ScanHit] = [:]
    private var peripheral: CBPeripheral?
    private var writeChar: CBCharacteristic?
    private var notifyChar: CBCharacteristic?
    private var discovered: [String: [CBCharInfo]] = [:]
    private var notifyLog: [Data] = []
    private var notifyMeta: [(String, Data)] = []
    private var pendingCharServices = 0
    private var readyToWrite = true
    private var writeWaiter: CheckedContinuation<Void, Never>?
    private var powerWaiter: CheckedContinuation<Void, Error>?
    private var connectWaiter: CheckedContinuation<Void, Error>?
    private var discoverWaiter: CheckedContinuation<Void, Error>?
    private var notifyWaiter: CheckedContinuation<Void, Error>?
    private var writeRespWaiter: CheckedContinuation<Void, Error>?

    struct ScanHit {
        var name: String
        var rssi: Int
        var uuids: [String]
        var mfg: String
        var connectable: Bool
        var peripheral: CBPeripheral
    }

    override init() {
        super.init()
        self.central = CBCentralManager(delegate: self, queue: .main)
    }

    func waitUntilOn() async throws {
        if central.state == .poweredOn { return }
        try await withThrowingTimeout(seconds: 12) {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                self.powerWaiter = c
            }
        }
    }

    func scan(seconds: TimeInterval) async throws -> [ScanHit] {
        try await waitUntilOn()
        scanHits.removeAll()
        central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
        try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
        central.stopScan()
        return Array(scanHits.values).sorted { $0.rssi > $1.rssi }
    }

    func connect(_ p: CBPeripheral, timeout: TimeInterval = 12) async throws {
        if let old = peripheral, old.identifier != p.identifier {
            central.cancelPeripheralConnection(old)
        }
        peripheral = p
        p.delegate = self
        writeChar = nil
        notifyChar = nil
        discovered.removeAll()
        notifyLog.removeAll()
        try await withThrowingTimeout(seconds: timeout) {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                self.connectWaiter = c
                self.central.connect(p, options: nil)
            }
        }
    }

    func discover(timeout: TimeInterval = 12) async throws -> [String: [CBCharInfo]] {
        guard let p = peripheral else { throw PrinterError("not connected") }
        discovered.removeAll()
        try await withThrowingTimeout(seconds: timeout) {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                self.discoverWaiter = c
                p.discoverServices(nil)
            }
        }
        return discovered
    }

    func use(pick: GATTPick) async throws {
        guard let p = peripheral else { throw PrinterError("not connected") }
        let svc = p.services?.first { BLEUUID.normalize($0.uuid.uuidString) == pick.service }
        writeChar = svc?.characteristics?.first { BLEUUID.normalize($0.uuid.uuidString) == pick.write }
        if let nid = pick.notify {
            notifyChar = svc?.characteristics?.first { BLEUUID.normalize($0.uuid.uuidString) == nid }
        }
        guard writeChar != nil else { throw PrinterError("write characteristic missing after discover") }
        if let n = notifyChar {
            try await withThrowingTimeout(seconds: 8) {
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                    self.notifyWaiter = c
                    p.setNotifyValue(true, for: n)
                }
            }
        }
    }

    func writeChunks(_ chunks: [Data], mtu: Int = 160) async throws {
        guard let p = peripheral, let ch = writeChar else { throw PrinterError("no write characteristic") }
        let useResponse = ch.properties.contains(.write)
        for chunk in chunks {
            var offset = 0
            let bytes = [UInt8](chunk)
            while offset < bytes.count {
                if !useResponse {
                    while !p.canSendWriteWithoutResponse {
                        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
                            self.writeWaiter = c
                        }
                    }
                }
                let end = min(offset + mtu, bytes.count)
                let slice = Data(bytes[offset..<end])
                if useResponse {
                    try await withThrowingTimeout(seconds: 5) {
                        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                            self.writeRespWaiter = c
                            p.writeValue(slice, for: ch, type: .withResponse)
                        }
                    }
                } else {
                    p.writeValue(slice, for: ch, type: .withoutResponse)
                    try await Task.sleep(nanoseconds: 6_000_000)
                }
                offset = end
            }
        }
        try await Task.sleep(nanoseconds: 500_000_000)
    }

    func findChar(service: String, uuid: String) -> CBCharacteristic? {
        let svc = peripheral?.services?.first { BLEUUID.normalize($0.uuid.uuidString) == service }
        return svc?.characteristics?.first { BLEUUID.normalize($0.uuid.uuidString) == uuid }
    }

    func subscribeAll() async throws {
        guard let p = peripheral else { throw PrinterError("not connected") }
        let chars = (p.services ?? []).flatMap { $0.characteristics ?? [] }
            .filter { $0.properties.contains(.notify) || $0.properties.contains(.indicate) }
        for ch in chars {
            do {
                try await withThrowingTimeout(seconds: 3) {
                    try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                        self.notifyWaiter = c
                        p.setNotifyValue(true, for: ch)
                    }
                }
            } catch {
                print("subscribe skip \(BLEUUID.normalize(ch.uuid.uuidString)): \(error)")
            }
        }
    }

    func maxWriteNR() -> Int {
        max(20, peripheral?.maximumWriteValueLength(for: .withoutResponse) ?? 20)
    }

    func write(_ data: Data, to ch: CBCharacteristic, mtu: Int = 160, paceNs: UInt64 = 8_000_000) async throws {
        guard let p = peripheral else { throw PrinterError("not connected") }
        var offset = 0
        let bytes = [UInt8](data)
        let useResponse = ch.properties.contains(.write) && !ch.properties.contains(.writeWithoutResponse)
        while offset < bytes.count {
            if !useResponse {
                while !p.canSendWriteWithoutResponse {
                    await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
                        self.writeWaiter = c
                    }
                }
            }
            let end = min(offset + mtu, bytes.count)
            let slice = Data(bytes[offset..<end])
            if useResponse {
                try await withThrowingTimeout(seconds: 5) {
                    try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                        self.writeRespWaiter = c
                        p.writeValue(slice, for: ch, type: .withResponse)
                    }
                }
            } else {
                p.writeValue(slice, for: ch, type: .withoutResponse)
                if paceNs > 0 {
                    try await Task.sleep(nanoseconds: paceNs)
                }
            }
            offset = end
        }
    }

    func waitNotify(timeout: TimeInterval, after count: Int) async -> [Data] {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if notifyLog.count > count { return Array(notifyLog.dropFirst(count)) }
            try? await Task.sleep(nanoseconds: 40_000_000)
        }
        return Array(notifyLog.dropFirst(count))
    }

    func disconnect() {
        if let p = peripheral {
            central.cancelPeripheralConnection(p)
        }
    }

    var notifications: [Data] { notifyLog }
    var notifyTagged: [(String, Data)] { notifyMeta }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            powerWaiter?.resume()
            powerWaiter = nil
        case .unauthorized:
            powerWaiter?.resume(throwing: PrinterError(
                "Bluetooth permission denied — System Settings → Privacy & Security → Bluetooth → allow Pm290Print"
            ))
            powerWaiter = nil
        case .poweredOff:
            powerWaiter?.resume(throwing: PrinterError("Bluetooth is off"))
            powerWaiter = nil
        case .unsupported:
            powerWaiter?.resume(throwing: PrinterError("Bluetooth unsupported"))
            powerWaiter = nil
        default:
            break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let name = peripheral.name
            ?? (advertisementData[CBAdvertisementDataLocalNameKey] as? String)
            ?? ""
        let uuids = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID])?
            .map { BLEUUID.normalize($0.uuidString) } ?? []
        let mfgData = advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data
        let mfg = mfgData.map { $0.map { String(format: "%02x", $0) }.joined() } ?? ""
        let connectable = (advertisementData[CBAdvertisementDataIsConnectable] as? NSNumber)?.boolValue ?? true
        scanHits[peripheral.identifier] = ScanHit(
            name: name, rssi: RSSI.intValue, uuids: uuids, mfg: mfg,
            connectable: connectable, peripheral: peripheral
        )
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        connectWaiter?.resume()
        connectWaiter = nil
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        connectWaiter?.resume(throwing: error ?? PrinterError("connect failed"))
        connectWaiter = nil
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        if let error {
            discoverWaiter?.resume(throwing: error)
            discoverWaiter = nil
            return
        }
        let services = peripheral.services ?? []
        if services.isEmpty {
            discoverWaiter?.resume()
            discoverWaiter = nil
            return
        }
        pendingCharServices = services.count
        for s in services {
            peripheral.discoverCharacteristics(nil, for: s)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        let infos = (service.characteristics ?? []).map { ch -> CBCharInfo in
            var props: [String] = []
            if ch.properties.contains(.read) { props.append("read") }
            if ch.properties.contains(.write) { props.append("write") }
            if ch.properties.contains(.writeWithoutResponse) { props.append("writeNR") }
            if ch.properties.contains(.notify) { props.append("notify") }
            if ch.properties.contains(.indicate) { props.append("indicate") }
            return CBCharInfo(
                uuid: BLEUUID.normalize(ch.uuid.uuidString),
                canWrite: ch.properties.contains(.write) || ch.properties.contains(.writeWithoutResponse),
                canNotify: ch.properties.contains(.notify) || ch.properties.contains(.indicate),
                properties: props.joined(separator: ",")
            )
        }
        discovered[BLEUUID.normalize(service.uuid.uuidString)] = infos
        pendingCharServices -= 1
        if pendingCharServices <= 0 {
            discoverWaiter?.resume()
            discoverWaiter = nil
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        if let error {
            notifyWaiter?.resume(throwing: error)
        } else {
            notifyWaiter?.resume()
        }
        notifyWaiter = nil
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        if let error {
            writeRespWaiter?.resume(throwing: error)
        } else {
            writeRespWaiter?.resume()
        }
        writeRespWaiter = nil
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        if let v = characteristic.value {
            notifyLog.append(v)
            notifyMeta.append((BLEUUID.normalize(characteristic.uuid.uuidString), v))
        }
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
        readyToWrite = true
        writeWaiter?.resume()
        writeWaiter = nil
    }
}

struct PrinterError: Error, CustomStringConvertible {
    let description: String
    init(_ d: String) { description = d }
}

struct SavedState: Codable {
    var uuid: String
    var name: String
    var strategy: String?
    var write: String?
    var notify: String?
    var service: String?
}

enum StateFile {
    static var url: URL {
        if let home = ProcessInfo.processInfo.environment["PM290_HOME"], !home.isEmpty {
            return URL(fileURLWithPath: home).appendingPathComponent(".state.json")
        }
        return URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent(".state.json")
    }

    static func load() -> SavedState? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(SavedState.self, from: data)
    }

    static func save(_ s: SavedState) {
        if let data = try? JSONEncoder().encode(s) {
            try? data.write(to: url)
        }
    }
}

func withThrowingTimeout<T>(seconds: TimeInterval, body: @escaping @Sendable () async throws -> T) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask { try await body() }
        group.addTask {
            try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            throw PrinterError("timed out after \(Int(seconds))s")
        }
        let result = try await group.next()!
        group.cancelAll()
        return result
    }
}
