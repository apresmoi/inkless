import Foundation

private struct TestFailure: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

@main
private enum SwiftRegression {
    static func main() async {
        if CommandLine.arguments.contains("--fake-spp-launcher") {
            do { try await fakeSPPLauncher() }
            catch { fputs("fake SPP launcher: \(error)\n", stderr); exit(1) }
            return
        }
        do {
            if CommandLine.arguments.contains("--spp-only") {
                try testSPPResultValidation()
                try await testSPPLaunchLifecycle()
                print("swift SPP regression: ok (no Bluetooth)")
                return
            }
            try testCapturedJobParity()
            try testCLIJobExportParity()
            if CommandLine.arguments.contains("--parity-only") {
                print("swift capture parity: ok (2 app jobs; no Bluetooth)")
                return
            }
            try testHp6JobShape()
            try testHp6RasterRotation()
            try testHp6CLIExport()
            try testTSPLPolarityAndSize()
            try testPBMWriteCreatesParent()
            try testSPPResultValidation()
            try await testSPPLaunchLifecycle()
            try testCLIEntrypoints()
            try testCLIRejectsInvalidOptionsBeforeSideEffects()
            print("swift regression: ok")
        } catch {
            fputs("swift regression: \(error)\n", stderr)
            exit(1)
        }
    }

    private static func require(_ condition: @autoclosure () -> Bool, _ message: String) throws {
        if !condition() { throw TestFailure(message) }
    }

    private static func testCapturedJobParity() throws {
        let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent("test/fixtures/labelnize")
        for (name, height) in [("card", 104), ("ruler", 136)] {
            let raster = try Data(contentsOf: root.appendingPathComponent("\(name).raster.bin"))
            let expected = try Data(contentsOf: root.appendingPathComponent("\(name).job.bin"))
            try require(raster.count == 48 * height, "\(name): captured raster is incomplete")
            // Use the production CLI overload and a final 1=black raster. These
            // expected bytes came from successful app SPP traffic, not our builder.
            let parts = PrintJob.tsplParts(
                bytesPerRow: 48, height: height, bitmap: raster
            )
            let actual = parts.header + parts.bitmap + parts.trailer
            let difference = zip(actual, expected).enumerated().first { $0.element.0 != $0.element.1 }?.offset
                ?? min(actual.count, expected.count)
            try require(actual == expected,
                        "\(name): app SPP parity failed at byte \(difference); ours \(actual.count) bytes, app \(expected.count)")
        }
    }

    private static func testTSPLPolarityAndSize() throws {
        let source = Data([0x00, 0xFF, 0x55, 0x0A])
        let spp = PrintJob.tsplParts(
            widthBytes: 4, height: 101, bitmap: source, density: 10
        )
        try require(spp.bitmap == Data([0xFF, 0x00, 0xAA, 0xF5]), "SPP raster was not inverted exactly once")
        let header = String(decoding: spp.header, as: UTF8.self)
        try require(header.contains("SIZE 54.0 mm,12.625 mm\r\n"), "SIZE lost the exact eighth-mm height")
    }

    private static func testCLIJobExportParity() throws {
        let fixtures = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent("test/fixtures/labelnize")
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("inkless-export-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        for name in ["card", "ruler"] {
            let destination = root.appendingPathComponent("jobs/\(name).bin")
            let result = try runCLI(
                ["print", fixtures.appendingPathComponent("\(name).png").path,
                 "--export-job", destination.path],
                environment: ["INKLESS_PBM_OUTPUT": root.appendingPathComponent("last.pbm").path],
                timeout: 3
            )
            try require(result.status == 0 && result.output.contains("no Bluetooth"),
                        "\(name): offline CLI export failed: \(result.output)")
            let actual = try Data(contentsOf: destination)
            let expected = try Data(contentsOf: fixtures.appendingPathComponent("\(name).job.bin"))
            try require(actual == expected, "\(name): PNG-to-CLI export differs from the captured app job")
        }
        let missing = try runCLI([
            "print", fixtures.appendingPathComponent("card.png").path, "--export-job",
        ])
        try require(missing.status != 0 && missing.output.contains("needs a value"),
                    "missing export path did not fail before any transport setup")
        let blocker = root.appendingPathComponent("blocker")
        try Data([0]).write(to: blocker)
        let failure = try runCLI(
            ["print", fixtures.appendingPathComponent("card.png").path,
             "--export-job", blocker.appendingPathComponent("job.bin").path],
            environment: ["INKLESS_PBM_OUTPUT": root.appendingPathComponent("last.pbm").path]
        )
        try require(failure.status != 0 && !failure.output.contains("exported"),
                    "failed export was reported as successful")
    }

    /// Frame layout and job order, decoded back out of the bytes the printer
    /// would receive. Captured vendor jobs decode the same way; see
    /// `test/fixtures/hp6c` once a capture is in the tree.
    private static func testHp6JobShape() throws {
        let rows = Data(repeating: 0x5A, count: Hp6.rowBytes * Hp6.defaultRows)
        let job = Hp6.job(raster: rows, density: 13, firstSequence: 5)
        var frames: [(command: UInt8, sequence: UInt8, payload: Data)] = []
        var offset = 0
        while offset < job.count {
            try require(job.count - offset >= 10, "HP6 job ends mid-frame")
            try require(job[job.startIndex + offset] == 0x64, "HP6 frame lost its 0x64 start")
            let length = Int(job[job.startIndex + offset + 3]) | Int(job[job.startIndex + offset + 4]) << 8
            let end = offset + 10 + length
            try require(end <= job.count, "HP6 frame length runs past the job")
            try require(job[job.startIndex + end - 1] == 0x9B, "HP6 frame lost its 0x9b terminator")
            frames.append((job[job.startIndex + offset + 1], job[job.startIndex + offset + 2],
                           job.subdata(in: (offset + 5)..<(end - 5))))
            offset = end
        }
        try require(frames.map(\.command) == [0x0A, 0x09, 0x03, 0x02] + Array(repeating: 0x00, count: 12) + [0x03],
                    "HP6 job command order changed")
        try require(frames[1].payload == Data([13]), "HP6 density byte is not the one asked for")
        try require(frames[2].payload == Data([0x02, 0x20, 0x03]), "HP6 start command changed")
        try require(frames.last?.payload == Data([0x01, 0x20, 0x03]), "HP6 end command changed")
        try require(frames.map(\.sequence) == Array(5..<(5 + UInt8(frames.count))),
                    "HP6 sequence numbers are not consecutive")
        let sent = frames.filter { $0.command == 0x00 }.map(\.payload).reduce(Data(), +)
        try require(sent == rows, "HP6 raster did not survive chunking")
        try require(Hp6.density(dark: true, light: false) == 13
                    && Hp6.density(dark: false, light: true) == 5
                    && Hp6.density(dark: false, light: false) == 9, "HP6 density levels changed")
    }

    /// The quarter turn: a dot at the artwork's top-left must land at the start
    /// of the tape's last row, and nothing else may be inked.
    private static func testHp6RasterRotation() throws {
        var landscape = Data(count: 36 * Hp6.widthDots)
        landscape[0] = 0x80
        let rows = try Hp6.rasterRows(
            landscape: landscape, bytesPerRow: 36, height: Hp6.widthDots)
        try require(rows.count == Hp6.rowBytes * Hp6.defaultRows, "HP6 raster is the wrong size")
        let inked = rows.enumerated().filter { $0.element != 0 }
        try require(inked.count == 1 && inked[0].offset == (Hp6.defaultRows - 1) * Hp6.rowBytes
                    && inked[0].element == 0x80, "HP6 quarter turn moved the dot elsewhere")

        // Artwork that does not fill the label is centred, not stretched.
        var small = Data(count: 1 * 8)
        small[0] = 0x80
        let centred = try Hp6.rasterRows(landscape: small, bytesPerRow: 1, height: 8)
        let centredInk = centred.enumerated().filter { $0.element != 0 }
        try require(centredInk.count == 1, "centred artwork inked more than one dot")
        let row = centredInk[0].offset / Hp6.rowBytes
        let column = (centredInk[0].offset % Hp6.rowBytes) * 8 + centredInk[0].element.leadingZeroBitCount
        try require(row == Hp6.defaultRows - 1 - (Hp6.defaultRows - 8) / 2
                    && column == (Hp6.widthDots - 8) / 2, "centred artwork landed off-centre")

        for bad in [(bytesPerRow: 40, height: 8), (bytesPerRow: 4, height: 200)] {
            do {
                _ = try Hp6.rasterRows(
                    landscape: Data(count: bad.bytesPerRow * bad.height),
                    bytesPerRow: bad.bytesPerRow, height: bad.height)
                throw TestFailure("HP6 accepted artwork larger than the label")
            } catch is PrinterError {}
        }
    }

    /// `--printer hp6 --export-job` writes a complete framed job, fits the
    /// artwork to the label, and never touches Bluetooth.
    private static func testHp6CLIExport() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("hp6-export-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let fixture = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent("test/fixtures/labelnize/card.png").path
        let destination = root.appendingPathComponent("label.bin")
        let result = try runCLI(
            ["print", fixture, "--printer", "hp6", "--export-job", destination.path],
            environment: ["INKLESS_PBM_OUTPUT": root.appendingPathComponent("last.pbm").path],
            timeout: 10
        )
        try require(result.status == 0, "HP6 export failed: \(result.output)")
        let job = try Data(contentsOf: destination)
        try require(job.count > Hp6.rowBytes * Hp6.defaultRows,
                    "HP6 export is too small to hold a label")
        try require(job.first == 0x64 && job.last == 0x9B, "HP6 export is not framed")

        // --width belongs to the PM290's roll and must not silently do nothing.
        let rejected = try runCLI(
            ["print", fixture, "--printer", "hp6", "--width", "288",
             "--export-job", root.appendingPathComponent("rejected.bin").path],
            environment: ["INKLESS_PBM_OUTPUT": root.appendingPathComponent("rejected.pbm").path],
            timeout: 10
        )
        try require(rejected.status != 0 && rejected.output.contains("--width"),
                    "HP6 accepted --width instead of rejecting it")
        try require(!FileManager.default.fileExists(
            atPath: root.appendingPathComponent("rejected.bin").path),
                    "rejected HP6 run still wrote a job")

        let unknown = try runCLI(
            ["print", fixture, "--printer", "hp7", "--dry"],
            environment: ["INKLESS_PBM_OUTPUT": root.appendingPathComponent("unknown.pbm").path],
            timeout: 10
        )
        try require(unknown.status != 0 && unknown.output.contains("--printer"),
                    "unknown --printer value was not rejected")
    }

    private static func testPBMWriteCreatesParent() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("inkless-swift-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let output = root.appendingPathComponent("missing/nested/last.pbm")
        let raster = (bytesPerRow: 1, height: 2, data: Data([0x80, 0x01]))
        try Raster.writePBM(raster, to: output.path)
        let actual = try Data(contentsOf: output)
        try require(actual == Data("P4\n8 2\n".utf8) + raster.data, "PBM side effect was missing or incomplete")
    }

    private static func testSPPResultValidation() throws {
        let request = SPP.Request(version: 1, id: UUID().uuidString, action: "print",
                                  address: nil, name: "PM290", parentPID: getpid(),
                                  jobPath: "/unused/job.bin", jobBytes: 4,
                                  jobSHA256: SPP.digest(Data([0, 10, 13, 26])),
                                  resultPath: "/unused/result.json", profile: "pm290")
        let good = SPP.Result(version: 1, id: request.id, status: "complete",
                              jobSHA256: request.jobSHA256, jobBytes: 4, bytesWritten: 4,
                              configVerified: true, completion: true, error: nil)
        try SPP.validate(good, for: request)
        let encoded = try JSONEncoder().encode(good)
        let fields = try JSONSerialization.jsonObject(with: encoded) as! [String: Any]
        for (key, value) in [
            ("id", UUID().uuidString), ("version", 2), ("jobSHA256", "wrong"),
            ("jobBytes", 5), ("status", "error"), ("bytesWritten", 3),
            ("configVerified", false), ("completion", false),
        ] as [(String, Any)] {
            var changed = fields
            changed[key] = value
            let bad = try JSONDecoder().decode(SPP.Result.self, from:
                JSONSerialization.data(withJSONObject: changed))
            do {
                try SPP.validate(bad, for: request)
                throw TestFailure("SPP accepted invalid \(key)")
            } catch is PrinterError {}
        }
    }

    /// The test binary acts as a LaunchServices stand-in in a child process.
    /// This path never instantiates Bluetooth, even when the hardware is on.
    private static func fakeSPPLauncher() async throws {
        let args = CommandLine.arguments
        guard let index = args.firstIndex(of: "--request"), index + 1 < args.count,
              let argsIndex = args.firstIndex(of: "--args"), argsIndex > 0 else {
            throw TestFailure("fake launcher received no request")
        }
        let app = URL(fileURLWithPath: args[argsIndex - 1])
        let countURL = app.appendingPathComponent("launch-count")
        let count = (try? String(contentsOf: countURL, encoding: .utf8)).flatMap(Int.init) ?? 0
        try Data("\(count + 1)".utf8).write(to: countURL)
        let requestURL = URL(fileURLWithPath: args[index + 1])
        let requestData = try Data(contentsOf: requestURL)
        let request = try JSONDecoder().decode(SPP.Request.self, from: requestData)
        try requestData.write(to: app.appendingPathComponent("observed-request.json"))
        let attrs = try FileManager.default.attributesOfItem(atPath: requestURL.deletingLastPathComponent().path)
        try require((attrs[.posixPermissions] as? NSNumber)?.intValue == 0o700,
                    "SPP request directory is not private")
        if let path = request.jobPath {
            let data = try Data(contentsOf: URL(fileURLWithPath: path))
            try require(data.count == request.jobBytes && SPP.digest(data) == request.jobSHA256,
                        "SPP changed the job before launching")
            try data.write(to: app.appendingPathComponent("observed-job.bin"))
        }
        let mode = try String(contentsOf: app.appendingPathComponent("mode"), encoding: .utf8)
        if mode == "missing" { return } // exit 0 is deliberately insufficient
        if mode == "hang" { try await Task.sleep(for: .seconds(10)); return }
        let resultURL = URL(fileURLWithPath: request.resultPath)
        if mode == "invalid" { try Data("not JSON".utf8).write(to: resultURL); return }
        let result = SPP.Result(version: 1, id: request.id, status: "complete",
                                jobSHA256: request.jobSHA256, jobBytes: request.jobBytes,
                                bytesWritten: request.jobBytes, configVerified: true,
                                completion: request.action == "print", error: nil)
        try JSONEncoder().encode(result).write(to: resultURL, options: .atomic)
    }

    private static func testSPPLaunchLifecycle() async throws {
        let manager = FileManager.default
        let root = manager.temporaryDirectory.appendingPathComponent("inkless-launch-test-\(UUID().uuidString)")
        try manager.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: root) }
        let app = root.appendingPathComponent("Fake.app")
        try manager.createDirectory(at: app, withIntermediateDirectories: false)
        let launcher = root.appendingPathComponent("open")
        let binary = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL.path
        let quoted = "'" + binary.replacingOccurrences(of: "'", with: "'\\''") + "'"
        try Data("#!/bin/sh\nexec \(quoted) --fake-spp-launcher \"$@\"\n".utf8).write(to: launcher)
        try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: launcher.path)
        var configuration = SPP.Configuration(appURL: app, launcherURL: launcher,
                                               temporaryRoot: root, timeout: 3)
        let job = try Data(contentsOf: URL(fileURLWithPath: "test/fixtures/labelnize/card.job.bin"))
        for mode in ["success", "missing", "invalid", "hang"] {
            try Data(mode.utf8).write(to: app.appendingPathComponent("mode"))
            configuration.timeout = mode == "hang" ? 0.2 : 3
            do {
                try await SPP.send(job: job, configuration: configuration)
                try require(mode == "success", "SPP accepted launcher mode \(mode)")
            } catch let error as PrinterError {
                try require(mode != "success", "SPP valid result failed: \(error)")
                let expected = ["missing": "without a result", "invalid": "invalid result", "hang": "timed out"]
                try require(error.description.contains(expected[mode] ?? "unexpected"),
                            "SPP failed for wrong reason in \(mode): \(error)")
            }
            let observed = try Data(contentsOf: app.appendingPathComponent("observed-job.bin"))
            try require(observed == job, "SPP launch altered the captured binary job")
            let leftovers = try manager.contentsOfDirectory(atPath: root.path).filter { $0.hasPrefix("inkless-spp-") }
            try require(leftovers.isEmpty, "SPP leaked request directory after \(mode)")
        }
        try Data("success".utf8).write(to: app.appendingPathComponent("mode"))
        configuration.timeout = 3
        try await SPP.send(job: nil, configuration: configuration)
        let probe = try JSONDecoder().decode(SPP.Request.self, from: Data(contentsOf: app.appendingPathComponent("observed-request.json")))
        try require(probe.action == "probe" && probe.jobPath == nil && probe.jobBytes == 0 && probe.jobSHA256.isEmpty,
                    "SPP probe launched with print content")
        let launches = try String(contentsOf: app.appendingPathComponent("launch-count"), encoding: .utf8)
        try require(launches == "5", "SPP retried a launch automatically")
        let cancelledConfiguration = configuration
        let cancelled = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            try await SPP.send(job: job, configuration: cancelledConfiguration)
        }
        do {
            try await cancelled.value
            throw TestFailure("SPP accepted a cancelled request")
        } catch is CancellationError {}
        let afterCancel = try String(contentsOf: app.appendingPathComponent("launch-count"), encoding: .utf8)
        try require(afterCancel == launches, "cancelled SPP request launched a helper")
        var missingHelper = configuration
        missingHelper.appURL = root.appendingPathComponent("missing.app")
        do {
            try await SPP.send(job: job, configuration: missingHelper)
            throw TestFailure("SPP launched without its helper app")
        } catch let error as PrinterError {
            try require(error.description.contains("helper is missing"), "missing helper failed for wrong reason")
        }
        let afterMissing = try String(contentsOf: app.appendingPathComponent("launch-count"), encoding: .utf8)
        try require(afterMissing == launches, "SPP launched with a missing helper")
    }

    private static func runCLI(
        _ arguments: [String], environment: [String: String] = [:], timeout: TimeInterval = 1
    ) throws -> (status: Int32, output: String, elapsed: TimeInterval) {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent("inkless")
        process.arguments = arguments
        process.environment = ProcessInfo.processInfo.environment.merging(environment) { _, new in new }
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        let started = Date()
        try process.run()
        let deadline = started.addingTimeInterval(timeout)
        while process.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.01)
        }
        if process.isRunning {
            process.terminate()
            process.waitUntilExit()
            throw TestFailure("CLI did not finish within \(timeout)s: \(arguments.joined(separator: " "))")
        }
        let output = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        return (process.terminationStatus, output, Date().timeIntervalSince(started))
    }

    private static func testCLIEntrypoints() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("inkless-cli-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let good = root.appendingPathComponent("new/last.pbm")
        let fixture = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent("test/fixtures/labelnize/card.png").path
        let dry = try runCLI(
            ["print", fixture, "--dry"], environment: ["INKLESS_PBM_OUTPUT": good.path]
        )
        try require(dry.status == 0 && FileManager.default.fileExists(atPath: good.path),
                    "dry-run CLI did not create its PBM side effect")

        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let blocker = root.appendingPathComponent("not-a-directory")
        try Data([0x00]).write(to: blocker)
        let bad = try runCLI(
            ["print", fixture, "--dry"],
            environment: ["INKLESS_PBM_OUTPUT": blocker.appendingPathComponent("last.pbm").path]
        )
        try require(bad.status != 0 && !bad.output.contains("dry run — wrote"),
                    "dry-run CLI swallowed its PBM write failure")
    }

    private static func testCLIRejectsInvalidOptionsBeforeSideEffects() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("inkless-invalid-options-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let fixture = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent("test/fixtures/labelnize/card.png").path

        for value in ["nan", "inf", "0", "-1", "385"] {
            let preview = root.appendingPathComponent("width-\(value).pbm")
            let job = root.appendingPathComponent("width-\(value).bin")
            let result = try runCLI(
                ["print", fixture, "--width", value, "--export-job", job.path],
                environment: ["INKLESS_PBM_OUTPUT": preview.path]
            )
            try require(result.status != 0 && result.output.contains("--width"),
                        "invalid width \(value) did not fail clearly")
            try require(!FileManager.default.fileExists(atPath: preview.path) &&
                        !FileManager.default.fileExists(atPath: job.path) &&
                        !result.output.contains("raster "),
                        "invalid width \(value) produced output before validation")
        }

        let missingPreview = root.appendingPathComponent("missing-width.pbm")
        let missingWidth = try runCLI(
            ["print", fixture, "--width"],
            environment: ["INKLESS_PBM_OUTPUT": missingPreview.path]
        )
        try require(missingWidth.status != 0 && missingWidth.output.contains("--width needs a value") &&
                    !FileManager.default.fileExists(atPath: missingPreview.path) &&
                    !missingWidth.output.contains("raster "),
                    "missing width reached raster or transport setup")

        for (option, trailing) in [
            ("--ble", ["--dry"]),
            ("--dryy", ["--export-job", root.appendingPathComponent("unknown.bin").path]),
        ] {
            let preview = root.appendingPathComponent("unknown-\(option.dropFirst(2)).pbm")
            let result = try runCLI(
                ["print", fixture, option] + trailing,
                environment: ["INKLESS_PBM_OUTPUT": preview.path, "INKLESS_HOME": root.path]
            )
            try require(result.status != 0 && result.output.contains("unknown option \(option)") &&
                        !FileManager.default.fileExists(atPath: preview.path) &&
                        !FileManager.default.fileExists(atPath: root.appendingPathComponent("unknown.bin").path) &&
                        !result.output.contains("raster ") && !result.output.contains("helper is missing"),
                        "unknown option \(option) reached raster or transport setup")
        }

        for option in ["--address", "--name"] {
            let preview = root.appendingPathComponent("missing-\(option.dropFirst(2)).pbm")
            let printResult = try runCLI(
                ["print", fixture, option],
                environment: ["INKLESS_PBM_OUTPUT": preview.path, "INKLESS_HOME": root.path]
            )
            try require(printResult.status != 0 && printResult.output.contains("\(option) needs a value") &&
                        !FileManager.default.fileExists(atPath: preview.path) &&
                        !printResult.output.contains("raster ") &&
                        !printResult.output.contains("helper is missing"),
                        "missing print value for \(option) reached raster or transport setup")

            let sppResult = try runCLI(
                ["spp", option], environment: ["INKLESS_HOME": root.path]
            )
            try require(sppResult.status != 0 && sppResult.output.contains("\(option) needs a value") &&
                        !sppResult.output.contains("helper is missing"),
                        "missing spp value for \(option) reached helper launch")
        }
    }

}
