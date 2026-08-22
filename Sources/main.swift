import CoreBluetooth
import Darwin
import Foundation

@main
enum Pm290 {
    static func main() async {
        setbuf(stdout, nil)
        setbuf(stderr, nil)
        let args = Array(CommandLine.arguments.dropFirst())
        do {
            try await run(args)
        } catch {
            fputs("error: \(error)\n", stderr)
            exit(1)
        }
    }

    static func run(_ args: [String]) async throws {
        guard let cmd = args.first else {
            printUsage()
            return
        }
        switch cmd {
        case "scan":
            try await cmdScan(seconds: flagDouble(args, "--seconds") ?? 12)
        case "dump":
            try await cmdDump(name: positional(args), seconds: flagDouble(args, "--seconds") ?? 12)
        case "probe":
            try await cmdProbe(seconds: flagDouble(args, "--seconds") ?? 10)
        case "auth":
            try await cmdAuth(args: args)
        case "feed":
            try await cmdFeed(args: args)
        case "poke":
            try await cmdPoke(args: args)
        case "tspl":
            try await cmdTspl(args: args)
        case "rcsp":
            try await cmdRcsp(args: args)
        case "spp":
            try await cmdSpp(args: args)
        case "selftest":
            try selfTestSanitizer()
            try await cmdPrint(input: nil, selftest: true, args: args)
        case "calibrate":
            try await cmdPrint(input: nil, selftest: false, args: args + ["--calibrate"])
        case "print":
            guard let input = positional(args) else {
                throw PrinterError("print needs a file, '-' for stdin, or a string")
            }
            try await cmdPrint(input: input, selftest: false, args: args)
        case "-h", "--help", "help":
            printUsage()
        default:
            printUsage()
            throw PrinterError("unknown command \(cmd)")
        }
    }

    static func printUsage() {
        print(
            """
            pm290 — PM290 sticker printer over BLE

            ./pm290 scan
            ./pm290 probe
            ./pm290 dump [name]
            ./pm290 poke
            ./pm290 tspl
            ./pm290 rcsp
            ./pm290 spp
            ./pm290 selftest [--dark]
            ./pm290 calibrate [--dark] [--ble]
            ./pm290 print <file.png|file.txt|-|text> [--dark] [--width 384] [--invert] [--ble]

            Do not pair the printer in System Settings. Power it on, then run scan.
            First launch asks for Bluetooth permission.
            """
        )
    }

    static func cmdScan(seconds: Double) async throws {
        let ble = BLE()
        print("scanning \(Int(seconds))s…")
        let hits = try await ble.scan(seconds: seconds)
        if hits.isEmpty {
            print("no BLE devices. power the printer on; if USB is plugged in, unplug it and try again.")
            return
        }
        for h in hits {
            let mark = looksLikePrinter(h) ? "*" : " "
            let name = h.name.isEmpty ? "(no name)" : h.name
            let u = h.uuids.isEmpty ? "" : "  svc=" + h.uuids.joined(separator: ",")
            let m = h.mfg.isEmpty ? "" : "  mfg=\(h.mfg)"
            let c = h.connectable ? "" : "  noconn"
            print("\(mark) \(h.peripheral.identifier.uuidString)  rssi=\(h.rssi)  \(name)\(u)\(m)\(c)")
        }
        let likely = hits.filter(looksLikePrinter)
        if likely.isEmpty {
            print("no printer advertisement.")
            print("this Jieli PM290 stops BLE while USB CDC is up — unplug USB, power-cycle, scan again.")
        } else {
            print("(* likely printer)")
        }
    }

    static func cmdProbe(seconds: Double) async throws {
        let ble = BLE()
        print("scanning \(Int(seconds))s…")
        let hits = try await ble.scan(seconds: seconds)
        let targets = Array(
            hits.filter { !isNoise($0) && $0.connectable && $0.rssi >= -92 }.prefix(12)
        )
        if targets.isEmpty {
            print("nothing left after dropping Apple/headphones/lights. \(hits.count) ads seen.")
            return
        }
        print("probing \(targets.count) connectable non-noise devices…")
        for h in targets {
            let name = h.name.isEmpty ? "(no name)" : h.name
            print("— \(h.peripheral.identifier.uuidString)  rssi=\(h.rssi)  \(name)  mfg=\(h.mfg)")
            do {
                try await ble.connect(h.peripheral, timeout: 4)
                let gatt = try await ble.discover(timeout: 6)
                if gatt.isEmpty {
                    print("  (no services)")
                }
                for (sid, chars) in gatt.sorted(by: { $0.key < $1.key }) {
                    print("  service \(sid)")
                    for c in chars {
                        print("    \(c.uuid)  [\(c.properties)]")
                    }
                }
                if let pick = GATT.pick(services: gatt) {
                    print("  PICK strategy=\(pick.strategy) write=\(pick.write)")
                    if looksLikePrinterGATT(gatt) || looksLikePrinter(h) {
                        persist(hit: h, pick: pick)
                        print("  this looks like the printer — saved")
                    }
                }
                ble.disconnect()
                try await Task.sleep(nanoseconds: 250_000_000)
            } catch {
                print("  skip: \(error)")
                ble.disconnect()
            }
        }
    }

    static func isNoise(_ h: BLE.ScanHit) -> Bool {
        let n = h.name.uppercased()
        if n.contains("WH-1000") || n.contains("WH-CH") || n.contains("AIRPOD") { return true }
        if n.contains("QUEST") || n.contains("HUE ") || n.contains("GOVEE") { return true }
        if n.contains("ACTON") || n.contains("EOS") || n.contains("WOHNZIMMER") { return true }
        if n.contains("MAGIC TRACKPAD") || n.hasPrefix("LE_") && n.contains("XM") { return true }
        if h.mfg.hasPrefix("4c00") { return true }
        if !h.connectable { return true }
        return false
    }

    static func looksLikePrinterGATT(_ gatt: [String: [CBCharInfo]]) -> Bool {
        let keys = gatt.keys.joined().uppercased()
        return keys.contains("FF00") || keys.contains("AE30") || keys.contains("AE00")
            || keys.contains("FFF0") || keys.contains("AE80") || keys.contains("FFB0")
    }

    static func cmdDump(name: String?, seconds: Double) async throws {
        let ble = BLE()
        let hit = try await pickDevice(ble: ble, name: name, seconds: seconds)
        print("connecting \(hit.name.isEmpty ? hit.peripheral.identifier.uuidString : hit.name)…")
        try await ble.connect(hit.peripheral)
        let gatt = try await ble.discover()
        if gatt.isEmpty {
            print("no GATT services")
        }
        for (sid, chars) in gatt.sorted(by: { $0.key < $1.key }) {
            print("service \(sid)")
            for c in chars {
                print("  \(c.uuid)  [\(c.properties)]")
            }
        }
        if let pick = GATT.pick(services: gatt) {
            print("pick strategy=\(pick.strategy) write=\(pick.write)")
            persist(hit: hit, pick: pick)
        }
        ble.disconnect()
    }

    /// Regression coverage for `PrintJob.tsplSafeBitmap` without a SwiftPM
    /// test target: `make check` runs `./pm290 selftest --dry`, which hits
    /// this before any BLE/serial I/O and throws (non-zero exit) on the
    /// first violated invariant.
    static func selfTestSanitizer() throws {
        let forbidden: Set<UInt8> = [0x00, 0x0A, 0x0D, 0x1A]
        let bytesPerRow = 48
        let height = 240

        // Solid black source (1=black convention): every byte inverts to
        // 0x00, the original bug repro where every row dropped the same
        // bit-0 column and stacked into a visible vertical white line.
        var blackBitmap = Data(count: bytesPerRow * height)
        for i in 0..<blackBitmap.count { blackBitmap[i] = 0xFF }

        let safe = PrintJob.tsplSafeBitmap(blackBitmap, bytesPerRow: bytesPerRow)
        guard safe.count == blackBitmap.count else {
            throw PrinterError("selftest: sanitiser changed byte count")
        }

        var droppedBitByCol: [Int: Set<UInt8>] = [:]
        for row in 0..<height {
            for col in 0..<bytesPerRow {
                let out = safe[row * bytesPerRow + col]
                if forbidden.contains(out) {
                    throw PrinterError(
                        "selftest: sanitiser produced forbidden byte \(String(format: "0x%02X", out)) at row=\(row) col=\(col)"
                    )
                }
                // Source byte inverts to 0x00, so `out` itself is the diff.
                if out == 0 || (out & (out &- 1)) != 0 {
                    throw PrinterError(
                        "selftest: sanitiser did not set exactly one bit at row=\(row) col=\(col) (out=\(String(format: "0x%02X", out)))"
                    )
                }
                droppedBitByCol[col, default: []].insert(UInt8(out.trailingZeroBitCount))
            }
        }
        guard droppedBitByCol.values.allSatisfy({ $0.count > 1 }) else {
            throw PrinterError("selftest: sanitiser's dropped bit is fixed for some column across rows — dots would realign into a visible line")
        }

        // A byte that inverts to an already-safe value must pass through
        // bit-identical.
        let untouched = PrintJob.tsplSafeBitmap(Data([0x00]), bytesPerRow: 1)
        guard untouched == Data([0xFF]) else {
            throw PrinterError("selftest: sanitiser altered an already-safe byte")
        }

        // Regression: the naive bit for row=4,col=0 (start bit 4) lands on
        // 0x0A | 0x10 == 0x1A, itself forbidden. Force that exact position
        // and confirm the walk steps past it instead of emitting it.
        var trapBitmap = blackBitmap
        trapBitmap[4 * bytesPerRow] = ~UInt8(0x0A)
        let trapOut = PrintJob.tsplSafeBitmap(trapBitmap, bytesPerRow: bytesPerRow)[4 * bytesPerRow]
        guard trapOut != 0x1A, !forbidden.contains(trapOut) else {
            throw PrinterError("selftest: sanitiser hit the 0x0A|0x10==0x1A trap (out=\(String(format: "0x%02X", trapOut)))")
        }
        guard trapOut == 0x2A else {
            throw PrinterError("selftest: sanitiser trap byte resolved unexpectedly (out=\(String(format: "0x%02X", trapOut)), want 0x2A)")
        }

        print("selftest: sanitiser ok — \(safe.count) bytes checked, 0 forbidden, dropped bit scatters across all \(droppedBitByCol.count) columns")
    }

    static func cmdPrint(input: String?, selftest: Bool, args: [String]) async throws {
        let width = Int(flagDouble(args, "--width") ?? 384)
        let invert = args.contains("--invert")

        let raster: (bytesPerRow: Int, height: Int, data: Data)
        if args.contains("--calibrate") {
            raster = Raster.calibration(width: width)
        } else if selftest {
            raster = Raster.testCard(width: width)
        } else {
            raster = try Raster.fromInput(input!, width: width, invert: invert)
        }
        let ink = Raster.blackCount(raster)
        let total = raster.bytesPerRow * 8 * raster.height
        print("raster \(raster.bytesPerRow * 8)x\(raster.height)  \(raster.data.count) bytes  black=\(ink)/\(total)")
        try? Raster.writePBM(raster, to: "/tmp/pm290/last.pbm")
        if ink < 80 {
            throw PrinterError("raster is almost empty (\(ink) black pixels) — not sending")
        }
        if args.contains("--dry") {
            print("dry run — wrote /tmp/pm290/last.pbm")
            return
        }

        let tsplDensity = args.contains("--dark") ? 15 : args.contains("--light") ? 6 : 10
        let forceBle = args.contains("--ble")
        let serialPath = "/dev/cu.PM290"
        if !forceBle, FileManager.default.fileExists(atPath: serialPath) {
            let parts = PrintJob.tsplParts(
                bytesPerRow: raster.bytesPerRow,
                height: raster.height,
                bitmap: raster.data,
                density: tsplDensity,
                sanitize: false
            )
            var job = parts.header
            job.append(parts.bitmap)
            job.append(parts.trailer)
            print("spp \(serialPath)  BITMAP \(raster.bytesPerRow * 8)x\(raster.height)  \(job.count)b  zeros=\(parts.bitmap.filter { $0 == 0 }.count)  density=\(tsplDensity)")
            do {
                try sendSerialJob(job, path: serialPath)
                print("done")
                return
            } catch {
                print("spp failed (\(error)) — falling back to BLE")
            }
        }

        let ble = BLE()
        let hit = try await pickDevice(ble: ble, name: flagValue(args, "--name"), seconds: flagDouble(args, "--seconds") ?? 12)
        print("connecting \(hit.name.isEmpty ? hit.peripheral.identifier.uuidString : hit.name)…")
        try await ble.connect(hit.peripheral)
        let gatt = try await ble.discover()
        guard let pick = GATT.pick(services: gatt) else {
            throw PrinterError("no writable GATT characteristic")
        }
        print("strategy \(pick.strategy)  write \(pick.write)")
        persist(hit: hit, pick: pick)
        try await ble.use(pick: pick)
        let parts = PrintJob.tsplParts(
            bytesPerRow: raster.bytesPerRow,
            height: raster.height,
            bitmap: raster.data,
            density: tsplDensity,
            sanitize: true
        )
        print("ble BITMAP \(raster.bytesPerRow * 8)x\(raster.height)  density=\(tsplDensity)")
        try await sendTsplParts(ble: ble, header: parts.header, bitmap: parts.bitmap, trailer: parts.trailer)
        print("done")
        ble.disconnect()
        try await Task.sleep(nanoseconds: 300_000_000)
    }

    static func sendSerialJob(_ job: Data, path: String) throws {
        let home = ProcessInfo.processInfo.environment["PM290_HOME"]
            ?? FileManager.default.currentDirectoryPath
        let script = URL(fileURLWithPath: home).appendingPathComponent("serial_send.py").path
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        proc.arguments = ["-u", script]
        proc.environment = ProcessInfo.processInfo.environment.merging(["PM290_SERIAL": path]) { _, n in n }
        let input = Pipe()
        let err = Pipe()
        proc.standardInput = input
        proc.standardOutput = FileHandle.standardError
        proc.standardError = err
        try proc.run()
        input.fileHandleForWriting.write(job)
        input.fileHandleForWriting.closeFile()
        proc.waitUntilExit()
        let e = String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        if !e.isEmpty { fputs(e, stderr) }
        if proc.terminationStatus != 0 {
            throw PrinterError("serial_send failed (\(proc.terminationStatus)): \(e)")
        }
    }

    static func jieliChallenge(from packets: [Data]) -> Data? {
        for p in packets.reversed() {
            if p.count == 17, p[0] == 0x00 || p[0] == 0x01 { return p.dropFirst() }
            if p.count == 16 { return p }
        }
        return nil
    }

    static func jieliAuth(ble: BLE, ctrl: CBCharacteristic, key: Data) async throws -> Bool {
        // RcspAuth.startAuth: optional reset, then 0x00 + 16 random.
        // Device replies 0x01 + 16. Host finishes with getAuthOkData = 02 "pass".
        let reset = Data([0xFE, 0xDC, 0xBA, 0xC0, 0x06, 0x00, 0x02, 0x00, 0x01, 0xEF])
        try await ble.write(reset, to: ctrl)
        try await Task.sleep(nanoseconds: 500_000_000)

        var random = Data([0x00])
        random.append(contentsOf: (0..<16).map { _ in UInt8.random(in: 0...255) })
        print("auth send random \(random.map { String(format: "%02x", $0) }.joined())")
        var mark = ble.notifications.count
        try await ble.write(random, to: ctrl)
        _ = await ble.waitNotify(timeout: 2.0, after: mark)
        try await Task.sleep(nanoseconds: 350_000_000)
        let reply = Array(ble.notifications.dropFirst(mark))
        dumpNotifies(reply, prefix: "auth-dev")

        let pass = Data([0x02, 0x70, 0x61, 0x73, 0x73]) // 02 "pass"
        mark = ble.notifications.count
        try await ble.write(pass, to: ctrl)
        _ = await ble.waitNotify(timeout: 1.5, after: mark)
        try await Task.sleep(nanoseconds: 350_000_000)
        let ack = Array(ble.notifications.dropFirst(mark))
        dumpNotifies(ack, prefix: "auth-pass")

        let deviceChal = (reply + ack).last(where: { $0.count == 17 && $0[0] == 0x00 })
        if let chalPkt = deviceChal {
            do {
                let enc = try jieliNativeEncrypt(chalPkt)
                print("auth native \(enc.map { String(format: "%02x", $0) }.joined())")
                mark = ble.notifications.count
                try await ble.write(enc, to: ctrl)
                let a = await ble.waitNotify(timeout: 1.5, after: mark)
                dumpNotifies(a, prefix: "auth-ok")
                if a.contains(where: { $0 == pass || $0.first == 0x02 }) {
                    print("auth: unlocked")
                    return true
                }
            } catch {
                print("auth native encrypt failed: \(error)")
            }
        }
        print("auth: incomplete")
        return false
    }

    static func jieliNativeEncrypt(_ pkt: Data) throws -> Data {
        let home = ProcessInfo.processInfo.environment["PM290_HOME"]
            ?? FileManager.default.currentDirectoryPath
        let script = URL(fileURLWithPath: home).appendingPathComponent("jieli_encrypt.py").path
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        proc.arguments = ["-u", script, pkt.map { String(format: "%02x", $0) }.joined()]
        let out = Pipe()
        let err = Pipe()
        proc.standardInput = FileHandle.nullDevice
        proc.standardOutput = out
        proc.standardError = err
        try proc.run()
        proc.waitUntilExit()
        let hex = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard proc.terminationStatus == 0, hex.count >= 32, let data = hexToData(hex) else {
            let e = String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            throw PrinterError("jieli_encrypt failed: \(e)\(hex)")
        }
        return data
    }

    static func cmdAuth(args: [String]) async throws {
        let ble = BLE()
        let hit = try await pickDevice(ble: ble, name: flagValue(args, "--name") ?? "PM290", seconds: flagDouble(args, "--seconds") ?? 8)
        try await ble.connect(hit.peripheral)
        let gatt = try await ble.discover()
        guard let pick = GATT.pick(services: gatt) else { throw PrinterError("no gatt") }
        try await ble.use(pick: pick)
        guard let ctrl = ble.findChar(service: pick.service, uuid: pick.write) else { throw PrinterError("no write") }
        let key = Data(repeating: 0, count: 16)
        _ = try await jieliAuth(ble: ble, ctrl: ctrl, key: key)
        ble.disconnect()
    }

    static func cmdFeed(args: [String]) async throws {
        let lines = Int(flagDouble(args, "--lines") ?? 40)
        let ble = BLE()
        let hit = try await pickDevice(ble: ble, name: flagValue(args, "--name") ?? "PM290", seconds: flagDouble(args, "--seconds") ?? 8)
        print("connecting \(hit.name)…")
        try await ble.connect(hit.peripheral)
        let gatt = try await ble.discover()
        guard let pick = GATT.pick(services: gatt) else { throw PrinterError("no AE01") }
        try await ble.use(pick: pick)
        guard let ctrl = ble.findChar(service: GATT.ae00, uuid: GATT.ae01) else {
            throw PrinterError("no AE01")
        }
        _ = try await jieliAuth(ble: ble, ctrl: ctrl, key: Data(repeating: 0, count: 16))
        try await ble.subscribeAll()
        // AE01 is Jieli RCSP/auth. After unlock, Labelnize prints on FF02 / AE3B / FF04.
        let targets: [(String, String, String)] = [
            ("FF02", GATT.pocketService, GATT.pocketWrite),
            ("AE3B", GATT.ae3a, GATT.ae3b),
            ("FF04", GATT.pocketService, "0000FF04-0000-1000-8000-00805F9B34FB"),
            ("AE01", GATT.ae00, GATT.ae01),
        ]
        for (name, svc, uuid) in targets {
            guard let ch = ble.findChar(service: svc, uuid: uuid) else {
                print("skip \(name) — missing")
                continue
            }
            print("feeding \(lines) on \(name)…")
            try await sendPocketFeed(ble: ble, to: ch, lines: lines)
            try await sendCatFeed(ble: ble, to: ch, lines: lines)
            let n = await ble.waitNotify(timeout: 1.2, after: ble.notifications.count)
            dumpNotifies(n, prefix: "after-\(name)")
        }
        print("done — watch the paper")
        ble.disconnect()
    }

    static func sendPocketFeed(ble: BLE, to ch: CBCharacteristic, lines: Int) async throws {
        try await ble.write(Data([0x10, 0xFF, 0xF1, 0x03]), to: ch)
        try await ble.write(Data(repeating: 0, count: 12), to: ch)
        try await ble.write(Data([0x10, 0xFF, 0x10, 0x00, 0x01]), to: ch)
        try await ble.write(Data([0x1F, 0x11, 0x51]), to: ch)
        try await ble.write(Data([0x1B, 0x4A, UInt8(min(255, max(16, lines)))]), to: ch)
        try await ble.write(Data([0x10, 0xFF, 0xF1, 0x45]), to: ch)
    }

    static func sendCatFeed(ble: BLE, to ch: CBCharacteristic, lines: Int) async throws {
        try await ble.write(PrintJob.startPrintingNew(), to: ch)
        try await ble.write(PrintJob.startLattice(), to: ch)
        try await ble.write(PrintJob.catFeed(lines), to: ch)
        try await ble.write(PrintJob.endLattice(), to: ch)
    }

    static func cmdPoke(args: [String]) async throws {
        let ble = BLE()
        let hit = try await pickDevice(ble: ble, name: flagValue(args, "--name") ?? "PM290", seconds: flagDouble(args, "--seconds") ?? 8)
        print("connecting \(hit.name)…")
        try await ble.connect(hit.peripheral)
        let gatt = try await ble.discover()
        for (sid, chars) in gatt.sorted(by: { $0.key < $1.key }) {
            print("service \(sid)")
            for c in chars { print("  \(c.uuid)  [\(c.properties)]") }
        }
        guard let pick = GATT.pick(services: gatt) else { throw PrinterError("no gatt") }
        try await ble.use(pick: pick)
        try await ble.subscribeAll()
        guard let ctrl = ble.findChar(service: GATT.ae00, uuid: GATT.ae01) else {
            throw PrinterError("no AE01")
        }
        let unlocked = try await jieliAuth(ble: ble, ctrl: ctrl, key: Data(repeating: 0, count: 16))
        print("unlocked=\(unlocked)  mtu=\(ble.maxWriteNR())")

        var writes: [(String, CBCharacteristic)] = []
        for (sid, chars) in gatt {
            for info in chars where info.canWrite {
                if let ch = ble.findChar(service: sid, uuid: info.uuid) {
                    let short = String(info.uuid.dropFirst(4).prefix(4))
                    writes.append((short, ch))
                }
            }
        }
        writes.sort { $0.0 < $1.0 }
        print("writable: \(writes.map(\.0).joined(separator: ","))")

        let pocketEnable = Data([0x10, 0xFF, 0xF1, 0x03])
        let escFeed = Data([0x1B, 0x4A, 0x40])
        let mxwStatus = MXW01.getStatus()
        let catFeed = PrintJob.catFeed(40)

        for (name, ch) in writes {
            print("— poke \(name) pocket-enable + ESC feed")
            var mark = ble.notifications.count
            try await ble.write(pocketEnable, to: ch)
            try await ble.write(escFeed, to: ch)
            dumpNotifies(await ble.waitNotify(timeout: 0.8, after: mark), prefix: "\(name)-esc")

            print("— poke \(name) cat-A1")
            mark = ble.notifications.count
            try await ble.write(catFeed, to: ch)
            dumpNotifies(await ble.waitNotify(timeout: 0.8, after: mark), prefix: "\(name)-cat")

            print("— poke \(name) mxw-status")
            mark = ble.notifications.count
            try await ble.write(mxwStatus, to: ch)
            dumpNotifies(await ble.waitNotify(timeout: 0.8, after: mark), prefix: "\(name)-mxw")
        }
        print("poke done — did paper move on any of those?")
        ble.disconnect()
    }

    static func cmdTspl(args: [String]) async throws {
        let ble = BLE()
        let hit = try await pickDevice(ble: ble, name: flagValue(args, "--name") ?? "PM290", seconds: flagDouble(args, "--seconds") ?? 8)
        print("connecting \(hit.name)…")
        try await ble.connect(hit.peripheral)
        let gatt = try await ble.discover()
        guard let pick = GATT.pick(services: gatt) else { throw PrinterError("no gatt") }
        try await ble.use(pick: pick)

        let job: Data
        if args.contains("--selftest") {
            job = PrintJob.tsplSelfTest()
        } else if args.contains("--hello") {
            job = PrintJob.tsplHello()
        } else if args.contains("--bitmap") {
            job = PrintJob.tsplBitmap(height: Int(flagDouble(args, "--height") ?? 80))
        } else {
            job = PrintJob.tsplBitmap(height: 80)
        }
        print("tspl \(job.count)b")
        try await sendTsplJob(ble: ble, job: job)
        print("tspl done — watch the paper")
        ble.disconnect()
    }

    static func sendTsplJob(ble: BLE, job: Data) async throws {
        guard let ctrl = ble.findChar(service: GATT.ae00, uuid: GATT.ae01) else {
            throw PrinterError("no AE01")
        }
        let unlocked = try await jieliAuth(ble: ble, ctrl: ctrl, key: Data(repeating: 0, count: 16))
        if !unlocked { throw PrinterError("jieli auth failed") }
        try await ble.subscribeAll()
        guard let ff02 = ble.findChar(service: GATT.pocketService, uuid: GATT.pocketWrite) else {
            throw PrinterError("no FF02")
        }
        for (label, pkt) in [
            ("status", PrintJob.tsplStatus()),
            ("config", PrintJob.tspl(["CONFIG?"])),
        ] {
            print("— \(label) FF02")
            let mark = ble.notifications.count
            try await ble.write(pkt, to: ff02)
            dumpNotifies(await ble.waitNotify(timeout: 1.0, after: mark), prefix: label)
        }
        print("— job FF02 \(job.count)b  mtu=\(ble.maxWriteNR())")
        let mark = ble.notifications.count
        try await ble.write(job, to: ff02, mtu: 48, paceNs: 12_000_000)
        dumpNotifies(await ble.waitNotify(timeout: 8.0, after: mark), prefix: "ff02")
        dumpTagged(ble.notifyTagged)
        try await Task.sleep(nanoseconds: 2_000_000_000)
    }

    static func sendTsplParts(ble: BLE, header: Data, bitmap: Data, trailer: Data) async throws {
        guard let ctrl = ble.findChar(service: GATT.ae00, uuid: GATT.ae01) else {
            throw PrinterError("no AE01")
        }
        let unlocked = try await jieliAuth(ble: ble, ctrl: ctrl, key: Data(repeating: 0, count: 16))
        if !unlocked { throw PrinterError("jieli auth failed") }
        try await ble.subscribeAll()
        guard let ff02 = ble.findChar(service: GATT.pocketService, uuid: GATT.pocketWrite) else {
            throw PrinterError("no FF02")
        }
        for (label, pkt) in [
            ("status", PrintJob.tsplStatus()),
            ("config", PrintJob.tspl(["CONFIG?"])),
        ] {
            print("— \(label) FF02")
            let mark = ble.notifications.count
            try await ble.write(pkt, to: ff02)
            dumpNotifies(await ble.waitNotify(timeout: 1.0, after: mark), prefix: label)
        }
        print("— header \(header.count)b")
        try await ble.write(header, to: ff02, mtu: 160)
        print("— bitmap \(bitmap.count)b paced 48B/8ms")
        try await ble.write(bitmap, to: ff02, mtu: 48, paceNs: 8_000_000)
        print("— trailer \(trailer.count)b")
        let mark = ble.notifications.count
        try await ble.write(trailer, to: ff02, mtu: 160)
        dumpNotifies(await ble.waitNotify(timeout: 8.0, after: mark), prefix: "print")
        dumpTagged(ble.notifyTagged)
        let settle = max(3.0, Double(bitmap.count) / 4000)
        try await Task.sleep(nanoseconds: UInt64(settle * 1_000_000_000))
    }

    static func cmdRcsp(args: [String]) async throws {
        let ble = BLE()
        let hit = try await pickDevice(ble: ble, name: flagValue(args, "--name") ?? "PM290", seconds: flagDouble(args, "--seconds") ?? 8)
        print("connecting \(hit.name)…")
        try await ble.connect(hit.peripheral)
        let gatt = try await ble.discover()
        guard let pick = GATT.pick(services: gatt) else { throw PrinterError("no gatt") }
        try await ble.use(pick: pick)
        try await ble.subscribeAll()
        guard let ctrl = ble.findChar(service: GATT.ae00, uuid: GATT.ae01) else {
            throw PrinterError("no AE01")
        }
        _ = try await jieliAuth(ble: ble, ctrl: ctrl, key: Data(repeating: 0, count: 16))

        func send(_ label: String, _ pkt: Data) async throws {
            print("— \(label) \(pkt.map { String(format: "%02x", $0) }.joined())")
            let mark = ble.notifications.count
            try await ble.write(pkt, to: ctrl)
            dumpNotifies(await ble.waitNotify(timeout: 1.5, after: mark), prefix: label)
        }

        try await send("info", RCSP.getInfo(sn: 1))
        try await send("feat", RCSP.getFeatures(sn: 2))
        try await send("mtu", RCSP.pack(opcode: RCSP.setMtu, sn: 3, payload: Data([0x02, 0x12]))) // 530

        let feed = PrintJob.tsplFeed(dots: 80)
        try await send("data0", RCSP.wrap(RCSP.data, payload: feed, sn: 4, xm: 0))
        try await send("x255", RCSP.wrap(RCSP.extraCustom, payload: feed, sn: 5))
        try await send("x240", RCSP.wrap(RCSP.custom, payload: feed, sn: 6))

        if let ff02 = ble.findChar(service: GATT.pocketService, uuid: GATT.pocketWrite) {
            print("— TSPL on FF02 after RCSP")
            let mark = ble.notifications.count
            try await ble.write(feed, to: ff02)
            dumpNotifies(await ble.waitNotify(timeout: 1.5, after: mark), prefix: "ff02")
        }
        print("rcsp done — did paper move?")
        ble.disconnect()
    }

    static func cmdSpp(args: [String]) async throws {
        let edrDefault = flagValue(args, "--edr") ?? "82:A7:35:02:F3:E2"
        if args.contains("--classic-only") {
            let spp = SPP()
            try await spp.connect(address: edrDefault)
            let job = PrintJob.tsplBitmap(height: Int(flagDouble(args, "--height") ?? 80))
            print("spp write \(job.count)b TSPL")
            try spp.write(job)
            try await Task.sleep(nanoseconds: 2_000_000_000)
            for n in spp.notifications {
                print("spp-rx \(n.map { String(format: "%02x", $0) }.joined()) \(String(data: n, encoding: .utf8) ?? "")")
            }
            print("spp done — paper should have moved")
            spp.close()
            return
        }
        let ble = BLE()
        let hit = try await pickDevice(ble: ble, name: flagValue(args, "--name") ?? "PM290", seconds: flagDouble(args, "--seconds") ?? 8)
        print("connecting BLE \(hit.name)…")
        try await ble.connect(hit.peripheral)
        let gatt = try await ble.discover()
        guard let pick = GATT.pick(services: gatt) else { throw PrinterError("no gatt") }
        try await ble.use(pick: pick)
        try await ble.subscribeAll()
        guard let ctrl = ble.findChar(service: GATT.ae00, uuid: GATT.ae01) else {
            throw PrinterError("no AE01")
        }
        let unlocked = try await jieliAuth(ble: ble, ctrl: ctrl, key: Data(repeating: 0, count: 16))
        if !unlocked { throw PrinterError("jieli auth failed") }

        var mark = ble.notifications.count
        try await ble.write(RCSP.getInfo(sn: 1), to: ctrl)
        let infoPkts = await ble.waitNotify(timeout: 2.0, after: mark)
        dumpNotifies(infoPkts, prefix: "info")
        let target = infoPkts.compactMap { pkt -> RCSP.Target? in
            let t = RCSP.parseTargetInfo(pkt)
            return (t.edr != nil || t.ble != nil) ? t : nil
        }.last
        print("target proto=\(target?.protocolVersion ?? "?") bleOnly=\(target?.bleOnly ?? false) edr=\(target?.edr ?? "?") ble=\(target?.ble ?? "?")")

        let edr = target?.edr ?? flagValue(args, "--edr") ?? "82:A7:35:02:F3:E2"
        mark = ble.notifications.count
        // way=1 reconnect=0 — firmware "use classic SPP" (Labelnize NotifyCommunicationWay)
        try await ble.write(RCSP.switchDevice(sn: 7, flag: 1, extra: 0), to: ctrl)
        dumpNotifies(await ble.waitNotify(timeout: 0.8, after: mark), prefix: "switch")
        print("dropping BLE so classic can page…")
        ble.disconnect()
        try await Task.sleep(nanoseconds: 1_200_000_000)
        let spp = SPP()
        try await spp.connect(address: edr)
        let job = args.contains("--hello") ? PrintJob.tsplHello() : PrintJob.tsplFeed(dots: 80)
        print("spp write \(job.count)b TSPL")
        try spp.write(job)
        try await Task.sleep(nanoseconds: 2_000_000_000)
        for n in spp.notifications {
            print("spp-rx \(n.map { String(format: "%02x", $0) }.joined()) \(String(data: n, encoding: .utf8) ?? "")")
        }
        print("spp done — paper should have moved")
        spp.close()
        ble.disconnect()
    }

    static func printCat(
        ble: BLE, pick: GATTPick,
        raster: (bytesPerRow: Int, height: Int, data: Data)
    ) async throws {
        guard let ctrl = ble.findChar(service: pick.service, uuid: pick.write) else {
            throw PrinterError("missing AE01")
        }
        _ = try await jieliAuth(ble: ble, ctrl: ctrl, key: Data(repeating: 0, count: 16))
        let chunks = PrintJob.catRaster(
            bytesPerRow: raster.bytesPerRow, height: raster.height, bitmap: raster.data
        )
        let mtu = ble.maxWriteNR()
        var stream = Data()
        for c in chunks { stream.append(c) }
        print("cat-5178  rows=\(raster.height)  stream=\(stream.count)b  mtu=\(mtu)")
        var mark = ble.notifications.count
        var offset = 0
        while offset < stream.count {
            let end = min(offset + mtu, stream.count)
            try await ble.write(stream.subdata(in: offset..<end), to: ctrl, mtu: mtu)
            offset = end
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        let n = await ble.waitNotify(timeout: 4.0, after: mark)
        dumpNotifies(n, prefix: "cat")
    }

    static func printMXW01(
        ble: BLE, pick: GATTPick,
        raster: (bytesPerRow: Int, height: Int, data: Data),
        dark: Bool
    ) async throws {
        guard let ctrl = ble.findChar(service: pick.service, uuid: pick.write) else {
            throw PrinterError("missing AE01 control")
        }
        guard let dataSvc = pick.dataService, let dataUUID = pick.dataWrite,
              let dataChar = ble.findChar(service: dataSvc, uuid: dataUUID) else {
            throw PrinterError("missing AE3B data")
        }
        let (payload, lines) = MXW01.padded(
            bitmap: raster.data, bytesPerRow: raster.bytesPerRow, height: raster.height
        )
        print("mxw01  lines=\(lines)  data=\(payload.count)b  intensity=\(dark ? "0x7f" : "0x5d")")

        var mark = ble.notifications.count
        try await ble.write(MXW01.setIntensity(dark ? 0x7F : 0x5D), to: ctrl)
        try await ble.write(MXW01.getStatus(), to: ctrl)
        let status = await ble.waitNotify(timeout: 2.0, after: mark)
        dumpNotifies(status, prefix: "status")

        mark = ble.notifications.count
        try await ble.write(MXW01.printRequest(lines: lines), to: ctrl)
        let ack = await ble.waitNotify(timeout: 3.0, after: mark)
        dumpNotifies(ack, prefix: "print-req")

        print("sending \(lines) rows to AE3B…")
        var offset = 0
        while offset < payload.count {
            let end = min(offset + raster.bytesPerRow, payload.count)
            try await ble.write(payload.subdata(in: offset..<end), to: dataChar, mtu: 48)
            offset = end
            try await Task.sleep(nanoseconds: 15_000_000)
        }
        mark = ble.notifications.count
        try await ble.write(MXW01.flush(), to: ctrl)
        let done = await ble.waitNotify(timeout: 8.0, after: mark)
        dumpNotifies(done, prefix: "flush")
    }

    static func dumpNotifies(_ items: [Data], prefix: String = "notify") {
        if items.isEmpty {
            print("\(prefix): (none)")
            return
        }
        for n in items {
            print("\(prefix) \(n.map { String(format: "%02x", $0) }.joined())")
        }
    }

    static func dumpTagged(_ items: [(String, Data)]) {
        if items.isEmpty {
            print("notify: (none)")
            return
        }
        for (u, n) in items {
            let short = String(u.prefix(8))
            print("notify[\(short)] \(n.map { String(format: "%02x", $0) }.joined())")
        }
    }

    static func pickDevice(ble: BLE, name: String?, seconds: Double) async throws -> BLE.ScanHit {
        if let saved = StateFile.load() {
            print("scanning for saved \(saved.name.isEmpty ? saved.uuid : saved.name)…")
        }
        print("scanning \(Int(seconds))s…")
        let hits = try await ble.scan(seconds: seconds)
        if let name {
            let q = name.uppercased()
            if let hit = hits.first(where: {
                $0.name.localizedCaseInsensitiveContains(name)
                    || $0.peripheral.identifier.uuidString.uppercased().contains(q)
            }) {
                return hit
            }
        }
        if let saved = StateFile.load(),
           let hit = hits.first(where: { $0.peripheral.identifier.uuidString == saved.uuid }) {
            return hit
        }
        let printers = hits.filter(looksLikePrinter)
        if printers.count == 1 { return printers[0] }
        if printers.count > 1 {
            for h in printers {
                print("  candidate \(h.peripheral.identifier.uuidString)  \(h.name)  rssi=\(h.rssi)")
            }
            throw PrinterError("multiple printer-like devices — pass --name or run dump <name>")
        }
        if hits.isEmpty {
            throw PrinterError("no BLE devices. power the printer on; unplug USB if it is charging.")
        }
        print("no obvious printer name. nearby:")
        for h in hits.prefix(12) {
            print("  \(h.peripheral.identifier.uuidString)  rssi=\(h.rssi)  \(h.name.isEmpty ? "(no name)" : h.name)")
        }
        throw PrinterError("pass --name or dump <name> to pick one")
    }

    static func looksLikePrinter(_ h: BLE.ScanHit) -> Bool {
        let n = h.name.uppercased()
        let keys = ["PM290", "PM230", "PM220", "PM2", "NELKO", "TYPONOS", "LABEL", "PRINT", "JIELI", "POCKET", "M02", "GB0", "MXW", "PAPERANG", "PERIPAGE"]
        if keys.contains(where: { n.contains($0) }) { return true }
        let u = h.uuids.joined().uppercased()
        return u.contains("FF00") || u.contains("AE30") || u.contains("AE00") || u.contains("FFF0")
    }

    static func persist(hit: BLE.ScanHit, pick: GATTPick) {
        StateFile.save(SavedState(
            uuid: hit.peripheral.identifier.uuidString,
            name: hit.name,
            strategy: pick.strategy,
            write: pick.write,
            notify: pick.notify,
            service: pick.service
        ))
    }

    static func positional(_ args: [String]) -> String? {
        var skipNext = false
        for a in args.dropFirst() {
            if skipNext { skipNext = false; continue }
            if a.hasPrefix("--") {
                if a == "--name" || a == "--width" || a == "--seconds" { skipNext = true }
                continue
            }
            return a
        }
        return nil
    }

    static func flagValue(_ args: [String], _ name: String) -> String? {
        if let i = args.firstIndex(of: name), i + 1 < args.count { return args[i + 1] }
        return nil
    }

    static func flagDouble(_ args: [String], _ name: String) -> Double? {
        flagValue(args, name).flatMap(Double.init)
    }

    static func hexToData(_ hex: String) -> Data? {
        var s = hex
        if s.count % 2 != 0 { return nil }
        var d = Data()
        d.reserveCapacity(s.count / 2)
        var i = s.startIndex
        while i < s.endIndex {
            let j = s.index(i, offsetBy: 2)
            guard let b = UInt8(s[i..<j], radix: 16) else { return nil }
            d.append(b)
            i = j
        }
        return d
    }
}
