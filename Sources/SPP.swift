import Foundation
import IOBluetooth

final class SPP: NSObject, IOBluetoothRFCOMMChannelDelegate, IOBluetoothDevicePairDelegate {
    private var channel: IOBluetoothRFCOMMChannel?
    private var pairer: IOBluetoothDevicePair?
    private var pairWaiter: CheckedContinuation<Void, Error>?
    private var connWaiter: CheckedContinuation<Void, Error>?
    private var openWaiter: CheckedContinuation<Void, Error>?
    private var incoming: [Data] = []

    func connect(address: String, timeout: TimeInterval = 25) async throws {
        let dashed = address.replacingOccurrences(of: ":", with: "-").uppercased()
        guard let device = IOBluetoothDevice(addressString: dashed) else {
            throw PrinterError("classic device \(dashed) not found")
        }
        print(
            "classic \(dashed)  name=\(device.name ?? "(none)")  paired=\(device.isPaired())  connected=\(device.isConnected())"
        )
        if !device.isPaired() {
            print("pairing classic PM290 — accept the Mac Bluetooth prompt if one appears")
            try await pair(device, timeout: timeout)
            print("paired=\(device.isPaired())")
        }
        print("paging classic (BLE should be down)…")
        try await page(device, timeout: timeout)
        device.performSDPQuery(self, uuids: [IOBluetoothSDPUUID(uuid16: 0x1101)!])
        try await Task.sleep(nanoseconds: 1_500_000_000)
        if let recs = device.services as? [IOBluetoothSDPServiceRecord] {
            for rec in recs {
                var cid: BluetoothRFCOMMChannelID = 0
                _ = rec.getRFCOMMChannelID(&cid)
                print("sdp \(rec.getServiceName() ?? "?")  rfcomm=\(cid)")
            }
        } else {
            print("sdp: no records")
        }
        var tried: [BluetoothRFCOMMChannelID] = []
        let preferred = rfcommChannel(on: device)
        for cid in [preferred, 1, 2, 3, 4, 5, 6] where !tried.contains(cid) {
            tried.append(cid)
            do {
                print("try rfcomm \(cid)")
                try await openRFCOMM(device, channelID: cid, timeout: 6)
                print("spp open on \(cid)")
                return
            } catch {
                print("rfcomm \(cid) \(error)")
            }
        }
        throw PrinterError("no rfcomm channel opened")
    }

    func write(_ data: Data) throws {
        guard let channel else { throw PrinterError("spp not open") }
        var offset = 0
        let bytes = [UInt8](data)
        while offset < bytes.count {
            let n = min(600, bytes.count - offset)
            var slice = Array(bytes[offset..<(offset + n)])
            let err = slice.withUnsafeMutableBytes { buf in
                channel.writeSync(buf.baseAddress, length: UInt16(n))
            }
            if err != kIOReturnSuccess {
                throw PrinterError("spp write \(err)")
            }
            offset += n
        }
    }

    var notifications: [Data] { incoming }

    func close() {
        channel?.close()
        channel = nil
        pairer?.stop()
        pairer = nil
    }

    private func pair(_ device: IOBluetoothDevice, timeout: TimeInterval) async throws {
        try await withThrowingTimeout(seconds: timeout) {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                self.pairWaiter = c
                guard let p = IOBluetoothDevicePair(device: device) else {
                    c.resume(throwing: PrinterError("pair alloc failed"))
                    return
                }
                p.delegate = self
                self.pairer = p
                let err = p.start()
                if err != kIOReturnSuccess {
                    self.pairWaiter = nil
                    c.resume(throwing: PrinterError("pair start \(err)"))
                }
            }
        }
    }

    private func page(_ device: IOBluetoothDevice, timeout: TimeInterval) async throws {
        if device.isConnected() {
            print("classic already connected — closing to get a real ACL")
            device.closeConnection()
            try await Task.sleep(nanoseconds: 400_000_000)
        }
        try await withThrowingTimeout(seconds: timeout) {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                self.connWaiter = c
                let err = device.openConnection(
                    self,
                    withPageTimeout: BluetoothHCIPageTimeout(0x8000),
                    authenticationRequired: true
                )
                if err != kIOReturnSuccess {
                    self.connWaiter = nil
                    c.resume(throwing: PrinterError("page start \(err)"))
                }
            }
        }
        print("classic ACL up")
    }

    @objc func connectionComplete(_ device: IOBluetoothDevice, status: IOReturn) {
        if status == kIOReturnSuccess {
            connWaiter?.resume()
        } else {
            connWaiter?.resume(throwing: PrinterError("page complete \(status)"))
        }
        connWaiter = nil
    }

    private func rfcommChannel(on device: IOBluetoothDevice) -> BluetoothRFCOMMChannelID {
        if let rec = device.getServiceRecord(for: IOBluetoothSDPUUID(uuid16: 0x1101)) {
            var cid: BluetoothRFCOMMChannelID = 0
            if rec.getRFCOMMChannelID(&cid) == kIOReturnSuccess, cid != 0 {
                return cid
            }
        }
        if let recs = device.services as? [IOBluetoothSDPServiceRecord] {
            for rec in recs {
                var cid: BluetoothRFCOMMChannelID = 0
                if rec.getRFCOMMChannelID(&cid) == kIOReturnSuccess, cid != 0 {
                    print("sdp other rfcomm \(cid)  \(rec.getServiceName() ?? "")")
                    return cid
                }
            }
        }
        return 1
    }

    private func openRFCOMM(_ device: IOBluetoothDevice, channelID: BluetoothRFCOMMChannelID, timeout: TimeInterval) async throws {
        try await withThrowingTimeout(seconds: timeout) {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                var ch: IOBluetoothRFCOMMChannel?
                let err = device.openRFCOMMChannelSync(&ch, withChannelID: channelID, delegate: self)
                if let ch { self.channel = ch }
                if err != kIOReturnSuccess {
                    c.resume(throwing: PrinterError("openRFCOMM \(err)"))
                    return
                }
                if ch?.isOpen() == true {
                    c.resume()
                } else {
                    self.openWaiter = c
                }
            }
        }
    }

    func devicePairingStarted(_ sender: Any!) { print("pair started") }
    func devicePairingConnecting(_ sender: Any!) { print("pair connecting") }
    func devicePairingConnected(_ sender: Any!) { print("pair baseband up") }

    func devicePairingPINCodeRequest(_ sender: Any!) {
        print("pair PIN request — 0000")
        var pin = BluetoothPINCode()
        let digits: [UInt8] = [0x30, 0x30, 0x30, 0x30]
        withUnsafeMutableBytes(of: &pin) { buf in
            for (i, b) in digits.enumerated() where i < buf.count { buf[i] = b }
        }
        (sender as? IOBluetoothDevicePair)?.replyPINCode(4, pinCode: &pin)
    }

    func devicePairingUserConfirmationRequest(_ sender: Any!, numericValue: BluetoothNumericValue) {
        print("pair numeric \(numericValue) — accepting")
        (sender as? IOBluetoothDevicePair)?.replyUserConfirmation(true)
    }

    func devicePairingUserPasskeyNotification(_ sender: Any!, passkey: BluetoothPasskey) {
        print("pair passkey \(passkey) — enter on printer if it asks")
    }

    func devicePairingFinished(_ sender: Any!, error: IOReturn) {
        if error == kIOReturnSuccess {
            pairWaiter?.resume()
        } else {
            pairWaiter?.resume(throwing: PrinterError("pair finished \(error)"))
        }
        pairWaiter = nil
    }

    func deviceSimplePairingComplete(_ sender: Any!, status: BluetoothHCIEventStatus) {
        print("pair ssp status \(status)")
    }

    @objc func sdpQueryComplete(_ device: IOBluetoothDevice, status: IOReturn) {
        print("sdp complete \(status)")
    }

    func rfcommChannelOpenComplete(_ rfcommChannel: IOBluetoothRFCOMMChannel!, status error: IOReturn) {
        if error == kIOReturnSuccess {
            channel = rfcommChannel
            openWaiter?.resume()
        } else {
            openWaiter?.resume(throwing: PrinterError("rfcomm open \(error)"))
        }
        openWaiter = nil
    }

    func rfcommChannelClosed(_ rfcommChannel: IOBluetoothRFCOMMChannel!) {
        print("spp closed")
    }

    func rfcommChannelData(_ rfcommChannel: IOBluetoothRFCOMMChannel!, data dataPointer: UnsafeMutableRawPointer!, length dataLength: Int) {
        incoming.append(Data(bytes: dataPointer, count: dataLength))
    }
}
