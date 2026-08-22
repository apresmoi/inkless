import Foundation

enum AES128 {
    static func ecbEncrypt(key: Data, data: Data) -> Data? {
        guard key.count == 16, data.count % 16 == 0, !data.isEmpty else { return nil }
        var out = Data(count: data.count)
        var moved = 0
        let err = out.withUnsafeMutableBytes { o in
            key.withUnsafeBytes { k in
                data.withUnsafeBytes { d in
                    CCCrypt(
                        CCOperation(kCCEncrypt),
                        CCAlgorithm(kCCAlgorithmAES128),
                        CCOptions(kCCOptionECBMode),
                        k.baseAddress, k.count,
                        nil,
                        d.baseAddress, d.count,
                        o.baseAddress, data.count,
                        &moved
                    )
                }
            }
        }
        guard err == kCCSuccess else { return nil }
        return out.prefix(moved)
    }
}

enum CRC8 {
    static let table: [UInt8] = [
        0x00, 0x07, 0x0e, 0x09, 0x1c, 0x1b, 0x12, 0x15, 0x38, 0x3f, 0x36, 0x31, 0x24,
        0x23, 0x2a, 0x2d, 0x70, 0x77, 0x7e, 0x79, 0x6c, 0x6b, 0x62, 0x65, 0x48, 0x4f,
        0x46, 0x41, 0x54, 0x53, 0x5a, 0x5d, 0xe0, 0xe7, 0xee, 0xe9, 0xfc, 0xfb, 0xf2,
        0xf5, 0xd8, 0xdf, 0xd6, 0xd1, 0xc4, 0xc3, 0xca, 0xcd, 0x90, 0x97, 0x9e, 0x99,
        0x8c, 0x8b, 0x82, 0x85, 0xa8, 0xaf, 0xa6, 0xa1, 0xb4, 0xb3, 0xba, 0xbd, 0xc7,
        0xc0, 0xc9, 0xce, 0xdb, 0xdc, 0xd5, 0xd2, 0xff, 0xf8, 0xf1, 0xf6, 0xe3, 0xe4,
        0xed, 0xea, 0xb7, 0xb0, 0xb9, 0xbe, 0xab, 0xac, 0xa5, 0xa2, 0x8f, 0x88, 0x81,
        0x86, 0x93, 0x94, 0x9d, 0x9a, 0x27, 0x20, 0x29, 0x2e, 0x3b, 0x3c, 0x35, 0x32,
        0x1f, 0x18, 0x11, 0x16, 0x03, 0x04, 0x0d, 0x0a, 0x57, 0x50, 0x59, 0x5e, 0x4b,
        0x4c, 0x45, 0x42, 0x6f, 0x68, 0x61, 0x66, 0x73, 0x74, 0x7d, 0x7a, 0x89, 0x8e,
        0x87, 0x80, 0x95, 0x92, 0x9b, 0x9c, 0xb1, 0xb6, 0xbf, 0xb8, 0xad, 0xaa, 0xa3,
        0xa4, 0xf9, 0xfe, 0xf7, 0xf0, 0xe5, 0xe2, 0xeb, 0xec, 0xc1, 0xc6, 0xcf, 0xc8,
        0xdd, 0xda, 0xd3, 0xd4, 0x69, 0x6e, 0x67, 0x60, 0x75, 0x72, 0x7b, 0x7c, 0x51,
        0x56, 0x5f, 0x58, 0x4d, 0x4a, 0x43, 0x44, 0x19, 0x1e, 0x17, 0x10, 0x05, 0x02,
        0x0b, 0x0c, 0x21, 0x26, 0x2f, 0x28, 0x3d, 0x3a, 0x33, 0x34, 0x4e, 0x49, 0x40,
        0x47, 0x52, 0x55, 0x5c, 0x5b, 0x76, 0x71, 0x78, 0x7f, 0x6a, 0x6d, 0x64, 0x63,
        0x3e, 0x39, 0x30, 0x37, 0x22, 0x25, 0x2c, 0x2b, 0x06, 0x01, 0x08, 0x0f, 0x1a,
        0x1d, 0x14, 0x13, 0xae, 0xa9, 0xa0, 0xa7, 0xb2, 0xb5, 0xbc, 0xbb, 0x96, 0x91,
        0x98, 0x9f, 0x8a, 0x8d, 0x84, 0x83, 0xde, 0xd9, 0xd0, 0xd7, 0xc2, 0xc5, 0xcc,
        0xcb, 0xe6, 0xe1, 0xe8, 0xef, 0xfa, 0xfd, 0xf4, 0xf3,
    ]

    static func of(_ data: Data) -> UInt8 {
        var crc: UInt8 = 0
        for b in data { crc = table[Int(crc ^ b)] }
        return crc
    }
}

enum RCSP {
    static let getTargetFeatureMap: UInt8 = 2
    static let getTargetInfo: UInt8 = 3
    static let disconnectClassic: UInt8 = 6
    static let switchDeviceOp: UInt8 = 11
    static let setMtu: UInt8 = 209
    static let custom: UInt8 = 240
    static let extraCustom: UInt8 = 255
    static let data: UInt8 = 1

    static func pack(opcode: UInt8, sn: UInt8, payload: Data, xm: UInt8? = nil, hasResponse: Bool = true) -> Data {
        var body = Data([sn])
        if opcode == 1, let xm { body.append(xm) }
        body.append(payload)
        let paramLen = body.count
        var flags: UInt8 = 0x80 // command
        if hasResponse { flags |= 0x40 }
        var pkt = Data([0xFE, 0xDC, 0xBA, flags, opcode])
        pkt.append(UInt8((paramLen >> 8) & 0xFF))
        pkt.append(UInt8(paramLen & 0xFF))
        pkt.append(body)
        pkt.append(0xEF)
        return pkt
    }

    static func getInfo(sn: UInt8 = 1) -> Data {
        pack(opcode: getTargetInfo, sn: sn, payload: Data([0xFF, 0xFF, 0xFF, 0xFF]))
    }

    static func getFeatures(sn: UInt8 = 2) -> Data {
        pack(opcode: getTargetFeatureMap, sn: sn, payload: Data())
    }

    static func wrap(_ opcode: UInt8, payload: Data, sn: UInt8, xm: UInt8 = 0) -> Data {
        pack(opcode: opcode, sn: sn, payload: payload, xm: opcode == 1 ? xm : nil)
    }

    static func switchDevice(sn: UInt8 = 7, flag: UInt8 = 1, extra: UInt8 = 0) -> Data {
        pack(opcode: switchDeviceOp, sn: sn, payload: Data([flag, extra]))
    }

    struct Target {
        var edr: String?
        var ble: String?
        var bleOnly = false
        var protocolVersion: String?
    }

    static func parseTargetInfo(_ pkt: Data) -> Target {
        var t = Target()
        guard pkt.count >= 10, pkt[0] == 0xFE, pkt[1] == 0xDC, pkt[2] == 0xBA else { return t }
        let paramLen = (Int(pkt[5]) << 8) | Int(pkt[6])
        // response: status + sn, then TLVs
        var i = 9
        let end = min(pkt.count - 1, 7 + paramLen)
        while i + 2 <= end {
            let recLen = Int(pkt[i])
            let type = Int(pkt[i + 1])
            let dataLen = recLen - 1
            guard recLen >= 1, i + 1 + recLen <= end else { break }
            let data = pkt.subdata(in: (i + 2)..<(i + 2 + max(0, dataLen)))
            if type == 0, let b = data.first {
                t.protocolVersion = "V_\((b >> 4) & 0xF).\(b & 0xF)"
            } else if type == 2, data.count >= 6 {
                t.edr = data.prefix(6).map { String(format: "%02X", $0) }.joined(separator: ":")
            } else if type == 0x11, data.count >= 1 {
                t.bleOnly = data[0] == 1
                if data.count > 6 {
                    t.ble = data.subdata(in: 1..<7).map { String(format: "%02X", $0) }.joined(separator: ":")
                }
            }
            i += recLen + 1
        }
        return t
    }
}

enum MXW01 {
    static let minLines = 90

    static func command(_ id: UInt8, payload: Data) -> Data {
        var pkt = Data([0x22, 0x21, id, 0x00, UInt8(payload.count & 0xFF), UInt8((payload.count >> 8) & 0xFF)])
        pkt.append(payload)
        pkt.append(CRC8.of(payload))
        pkt.append(0xFF)
        return pkt
    }

    static func getStatus() -> Data { command(0xA1, payload: Data([0x00])) }
    static func setIntensity(_ n: UInt8) -> Data { command(0xA2, payload: Data([n])) }
    static func printRequest(lines: Int, mode: UInt8 = 0) -> Data {
        command(0xA9, payload: Data([UInt8(lines & 0xFF), UInt8((lines >> 8) & 0xFF), 0x30, mode]))
    }
    static func flush() -> Data { command(0xAD, payload: Data([0x00])) }

    static func lsbBitmap(_ msb: Data) -> Data {
        Data(msb.map { b in
            var x = b
            x = ((x & 0xF0) >> 4) | ((x & 0x0F) << 4)
            x = ((x & 0xCC) >> 2) | ((x & 0x33) << 2)
            x = ((x & 0xAA) >> 1) | ((x & 0x55) << 1)
            return x
        })
    }

    static func padded(bitmap: Data, bytesPerRow: Int, height: Int) -> (Data, Int) {
        var data = lsbBitmap(bitmap)
        var lines = height
        if lines < minLines {
            data.append(Data(count: (minLines - lines) * bytesPerRow))
            lines = minLines
        }
        return (data, lines)
    }
}

enum PrintJob {
    static func pocketRaster(bytesPerRow: Int, height: Int, bitmap: Data, density: Int, label: Bool) -> [Data] {
        var chunks: [Data] = []
        chunks.append(Data([0x10, 0xFF, 0xF1, 0x03]))
        chunks.append(Data(repeating: 0, count: 12))
        chunks.append(Data([0x10, 0xFF, 0x10, 0x00, UInt8(max(0, min(2, density)))]))
        if label {
            chunks.append(Data([0x1F, 0x11, 0x51]))
        }
        var header = Data([0x1D, 0x76, 0x30, 0x00])
        header.append(UInt8(bytesPerRow & 0xFF))
        header.append(UInt8((bytesPerRow >> 8) & 0xFF))
        header.append(UInt8(height & 0xFF))
        header.append(UInt8((height >> 8) & 0xFF))
        chunks.append(header + bitmap)
        if label {
            chunks.append(Data([0x1D, 0x0C]))
            chunks.append(Data([0x1F, 0x11, 0x50]))
        } else {
            chunks.append(Data([0x1B, 0x4A, 0x50]))
        }
        chunks.append(Data([0x10, 0xFF, 0xF1, 0x45]))
        return chunks
    }

    static func catLine(command: UInt8, payload: Data) -> Data {
        var pkt = Data([0x51, 0x78, command, 0x00])
        pkt.append(UInt8(payload.count & 0xFF))
        pkt.append(UInt8((payload.count >> 8) & 0xFF))
        pkt.append(payload)
        pkt.append(CRC8.of(payload))
        pkt.append(0xFF)
        return pkt
    }

    static func catU16(_ n: Int) -> Data {
        Data([UInt8(n & 0xFF), UInt8((n >> 8) & 0xFF)])
    }

    static func reverseBits(_ b: UInt8) -> UInt8 {
        var x = b
        x = ((x & 0xAA) >> 1) | ((x & 0x55) << 1)
        x = ((x & 0xCC) >> 2) | ((x & 0x33) << 2)
        x = ((x & 0xF0) >> 4) | ((x & 0x0F) << 4)
        return x
    }

    static func startPrintingNew() -> Data {
        Data([0x12, 0x51, 0x78, 0xA3, 0x00, 0x01, 0x00, 0x00, 0x00, 0xFF])
    }

    static func startLattice() -> Data {
        catLine(command: 0xA6, payload: Data([0xAA, 0x55, 0x17, 0x38, 0x44, 0x5F, 0x5F, 0x5F, 0x44, 0x38, 0x2C]))
    }

    static func endLattice() -> Data {
        catLine(command: 0xA6, payload: Data([0xAA, 0x55, 0x17, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x17]))
    }

    static func catRaster(bytesPerRow: Int, height: Int, bitmap: Data) -> [Data] {
        var chunks: [Data] = []
        chunks.append(startPrintingNew())
        chunks.append(catLine(command: 0xA3, payload: Data([0x00])))
        chunks.append(catLine(command: 0xA8, payload: Data([0x00])))
        chunks.append(catLine(command: 0xA4, payload: Data([50])))
        chunks.append(catLine(command: 0xBD, payload: Data([32])))
        chunks.append(catLine(command: 0xAF, payload: catU16(0x6000)))
        chunks.append(catLine(command: 0xBE, payload: Data([0x01])))
        chunks.append(catLine(command: 0xA9, payload: Data([0x00])))
        chunks.append(startLattice())
        var y = 0
        while y < height {
            let slice = bitmap.subdata(in: (y * bytesPerRow)..<((y + 1) * bytesPerRow))
            let rev = Data(slice.map(reverseBits))
            chunks.append(catLine(command: 0xA2, payload: rev))
            y += 1
        }
        chunks.append(endLattice())
        chunks.append(catLine(command: 0xBD, payload: Data([8])))
        chunks.append(catLine(command: 0xA1, payload: catU16(80)))
        chunks.append(catLine(command: 0xA3, payload: Data([0x00])))
        return chunks
    }

    static func catFeed(_ lines: Int) -> Data {
        catLine(command: 0xA1, payload: catU16(lines))
    }

    static func tspl(_ lines: [String]) -> Data {
        let s = lines.map { $0.hasSuffix("\r\n") ? $0 : $0 + "\r\n" }.joined()
        return Data(s.utf8)
    }

    static func tsplStatus() -> Data {
        Data([0x1B, 0x21, 0x3F, 0x0D, 0x0A]) // ESC ! ? CR LF
    }

    static func tsplFeed(dots: Int = 80) -> Data {
        tspl([
            "SIZE 54 mm,30 mm",
            "GAP 0 mm,0 mm",
            "DIRECTION 1,0",
            "CLS",
            "FEED \(dots)",
            "ALLEND",
        ])
    }

    static func tsplUnpause() -> Data {
        Data([0x1B, 0x21, 0x6F, 0x0D, 0x0A]) // ESC ! o
    }

    static func tsplSelfTest() -> Data {
        tspl(["SELFTEST"])
    }

    static func tsplHello() -> Data {
        tspl([
            "SIZE 54 mm,30 mm",
            "GAP 0 mm,0 mm",
            "DIRECTION 1,0",
            "DENSITY 8",
            "CLS",
            "TEXT 20,20,\"3\",0,2,2,\"HELLO\"",
            "PRINT 1,1",
            "ALLEND",
        ])
    }

    /// Labelnize capture: PRINT 1 then BITMAP, no GAP, ALLEND. widthBytes=48 → 384px.
    static func tsplBitmap(height: Int, density: Int = 10) -> Data {
        let widthBytes = 48
        var bmp = Data(count: widthBytes * height)
        let barRows = max(height / 2, min(80, height))
        for i in 0..<(barRows * widthBytes) { bmp[i] = 0xFF }
        return tsplRaster(bytesPerRow: widthBytes, height: height, bitmap: bmp, density: density)
    }

    /// Same Labelnize PRINT+BITMAP job, with a real 1-bit MSB raster.
    static func tsplRaster(bytesPerRow: Int, height: Int, bitmap: Data, density: Int = 10) -> Data {
        let widthBytes = 48
        var bmp = Data(count: widthBytes * height)
        if bytesPerRow == widthBytes {
            let n = min(bmp.count, bitmap.count)
            bmp.replaceSubrange(0..<n, with: bitmap.prefix(n))
        } else {
            for y in 0..<height {
                let src = y * bytesPerRow
                let dst = y * widthBytes
                let n = min(widthBytes, max(0, bytesPerRow))
                if n > 0, src + n <= bitmap.count {
                    bmp.replaceSubrange(dst..<(dst + n), with: bitmap.subdata(in: src..<(src + n)))
                }
            }
        }
        let parts = tsplParts(widthBytes: widthBytes, height: height, bitmap: bmp, density: density, sanitize: true)
        var out = parts.header
        out.append(parts.bitmap)
        out.append(parts.trailer)
        return out
    }

    /// header = SIZE…BITMAP…,  trailer = PRINT/ALLEND. BLE sanitizes NULs; SPP does not.
    static func tsplParts(
        widthBytes: Int, height: Int, bitmap: Data, density: Int, sanitize: Bool
    ) -> (header: Data, bitmap: Data, trailer: Data) {
        let page = sanitize ? tsplSafeBitmap(bitmap, bytesPerRow: widthBytes) : bitmap
        // Exact label height: a taller SIZE reprints the buffer (second half-cube).
        let heightMm = Double(height) / 8.0
        // Labelnize: PRINT starts the mechanism, BITMAP is the one image stream.
        // A PRINT *after* BITMAP printed a second copy.
        let header = tspl([
            String(format: "SIZE 54.0 mm,%.1f mm", heightMm),
            "GAP 0 mm,0 mm",
            "DIRECTION 0,0",
            "DENSITY \(density)",
            "CLS",
            "PRINT 1",
        ]) + Data("BITMAP 0,0,\(widthBytes),\(height),1,".utf8)
        let trailer = Data("\r\nALLEND\r\n".utf8)
        return (header, page, trailer)
    }

    static func tsplParts(
        bytesPerRow: Int, height: Int, bitmap: Data, density: Int = 10, sanitize: Bool
    ) -> (header: Data, bitmap: Data, trailer: Data) {
        let widthBytes = 48
        var bmp = Data(count: widthBytes * height)
        if bytesPerRow == widthBytes {
            let n = min(bmp.count, bitmap.count)
            bmp.replaceSubrange(0..<n, with: bitmap.prefix(n))
        } else {
            for y in 0..<height {
                let src = y * bytesPerRow
                let dst = y * widthBytes
                let n = min(widthBytes, max(0, bytesPerRow))
                if n > 0, src + n <= bitmap.count {
                    bmp.replaceSubrange(dst..<(dst + n), with: bitmap.subdata(in: src..<(src + n)))
                }
            }
        }
        return tsplParts(widthBytes: widthBytes, height: height, bitmap: bmp, density: density, sanitize: sanitize)
    }

    /// FF02 thermal: 0-bits burn, 1-bits skip. Invert our 1=black raster, then
    /// keep the payload free of C-string / line terminators. A forbidden byte
    /// gets exactly one bit set (skips one dot); which bit rotates with
    /// row+col so a solid fill loses a scattered diagonal of dots instead of
    /// stacking every row's loss into the same column (a visible white line
    /// every 8px). Candidate bits are tried in that rotated order because
    /// setting one can itself land on another forbidden byte, e.g.
    /// 0x0A | 0x10 == 0x1A.
    static func tsplSafeBitmap(_ data: Data, bytesPerRow: Int) -> Data {
        var out = Data(capacity: data.count)
        for (i, b) in data.enumerated() {
            let v = ~b
            guard tsplForbidden(v) else {
                out.append(v)
                continue
            }
            let row = i / bytesPerRow
            let col = i % bytesPerRow
            let start = (row + col) % 8
            var fixed = v
            for offset in 0..<8 {
                let bit = (start + offset) % 8
                let candidate = v | (1 << bit)
                if !tsplForbidden(candidate) {
                    fixed = candidate
                    break
                }
            }
            out.append(fixed)
        }
        return out
    }

    private static func tsplForbidden(_ b: UInt8) -> Bool {
        b == 0x00 || b == 0x0A || b == 0x0D || b == 0x1A
    }

    static func rawGSv0(bytesPerRow: Int, height: Int, bitmap: Data) -> [Data] {
        var header = Data([0x1B, 0x40, 0x1D, 0x76, 0x30, 0x00])
        header.append(UInt8(bytesPerRow & 0xFF))
        header.append(UInt8((bytesPerRow >> 8) & 0xFF))
        header.append(UInt8(height & 0xFF))
        header.append(UInt8((height >> 8) & 0xFF))
        return [header + bitmap + Data([0x1B, 0x64, 0x04])]
    }
}

struct GATTPick {
    let service: String
    let write: String
    let notify: String?
    let dataService: String?
    let dataWrite: String?
    let strategy: String
}

enum GATT {
    static let pocketService = "0000FF00-0000-1000-8000-00805F9B34FB"
    static let pocketWrite = "0000FF02-0000-1000-8000-00805F9B34FB"
    static let pocketNotify = "0000FF01-0000-1000-8000-00805F9B34FB"
    static let catService = "0000AE30-0000-1000-8000-00805F9B34FB"
    static let catWrite = "0000AE01-0000-1000-8000-00805F9B34FB"
    static let catNotify = "0000AE02-0000-1000-8000-00805F9B34FB"
    static let ae00 = "0000AE00-0000-1000-8000-00805F9B34FB"
    static let ae01 = "0000AE01-0000-1000-8000-00805F9B34FB"
    static let ae02 = "0000AE02-0000-1000-8000-00805F9B34FB"
    static let ae3a = "0000AE3A-0000-1000-8000-00805F9B34FB"
    static let ae3b = "0000AE3B-0000-1000-8000-00805F9B34FB"
    static let ae3c = "0000AE3C-0000-1000-8000-00805F9B34FB"
    static let fff0 = "0000FFF0-0000-1000-8000-00805F9B34FB"

    static func pick(services: [String: [CBCharInfo]]) -> GATTPick? {
        if services[ae00] != nil {
            return GATTPick(
                service: ae00, write: ae01, notify: ae02,
                dataService: ae3a, dataWrite: ae3b, strategy: "cat-ae00"
            )
        }
        if services[ae00] != nil, services[ae3a] != nil {
            return GATTPick(
                service: ae00, write: ae01, notify: ae02,
                dataService: ae3a, dataWrite: ae3b, strategy: "mxw01"
            )
        }
        if let s = services[pocketService], let w = s.first(where: { $0.uuid == pocketWrite }) {
            return GATTPick(service: pocketService, write: w.uuid, notify: pocketNotify, dataService: nil, dataWrite: nil, strategy: "pocket-ff00")
        }
        if let s = services[catService], let w = s.first(where: { $0.uuid == catWrite }) {
            return GATTPick(service: catService, write: w.uuid, notify: catNotify, dataService: nil, dataWrite: nil, strategy: "cat-ae30")
        }
        if let s = services[ae00], let w = s.first(where: { $0.canWrite }) {
            return GATTPick(service: ae00, write: w.uuid, notify: s.first(where: { $0.canNotify })?.uuid, dataService: nil, dataWrite: nil, strategy: "jieli-ae00")
        }
        if let s = services[fff0], let w = s.first(where: { $0.canWrite }) {
            return GATTPick(service: fff0, write: w.uuid, notify: s.first(where: { $0.canNotify })?.uuid, dataService: nil, dataWrite: nil, strategy: "fff0")
        }
        for (sid, chars) in services {
            if let w = chars.first(where: { $0.canWrite }) {
                return GATTPick(service: sid, write: w.uuid, notify: chars.first(where: { $0.canNotify })?.uuid, dataService: nil, dataWrite: nil, strategy: "first-writable")
            }
        }
        return nil
    }

    static func chunks(for strategy: String, bytesPerRow: Int, height: Int, bitmap: Data, density: Int, label: Bool) -> [Data] {
        switch strategy {
        case "cat-ae30":
            return PrintJob.catRaster(bytesPerRow: bytesPerRow, height: height, bitmap: bitmap)
        default:
            return PrintJob.pocketRaster(
                bytesPerRow: bytesPerRow, height: height, bitmap: bitmap, density: density, label: label
            )
        }
    }
}

struct CBCharInfo {
    let uuid: String
    let canWrite: Bool
    let canNotify: Bool
    let properties: String
}

enum BLEUUID {
    static func normalize(_ raw: String) -> String {
        let s = raw.uppercased()
        if s.count == 4 { return "0000\(s)-0000-1000-8000-00805F9B34FB" }
        if s.count == 8 { return "\(s)-0000-1000-8000-00805F9B34FB" }
        return s
    }
}
