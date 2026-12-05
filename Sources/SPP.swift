import CryptoKit
import Foundation
import Darwin

/// IOBluetooth needs a LaunchServices app with a running main event loop on
/// current macOS. Keep raster creation in the CLI; the small native app owns
/// only the Classic Bluetooth connection and reports verified completion.
enum SPP {
    struct Request: Codable {
        let version: Int
        let id: String
        let action: String
        let address: String?
        let name: String
        let parentPID: Int32
        let jobPath: String?
        let jobBytes: Int
        let jobSHA256: String
        let resultPath: String
        /// Printer protocol the helper speaks: "pm290" (TSPL over CONFIG?) or
        /// "hp6" (framed packets, serial-number handshake). Older helpers
        /// predate the field and default to PM290.
        let profile: String
    }

    struct Result: Codable {
        let version: Int
        let id: String
        let status: String
        let jobSHA256: String
        let jobBytes: Int
        let bytesWritten: Int
        let configVerified: Bool
        let completion: Bool
        let error: String?
    }

    struct Configuration {
        var appURL: URL
        var launcherURL = URL(fileURLWithPath: "/usr/bin/open")
        var temporaryRoot = FileManager.default.temporaryDirectory
        var timeout: TimeInterval = 45

        static func live() -> Configuration {
            let root = ProcessInfo.processInfo.environment["INKLESS_HOME"]
                ?? FileManager.default.currentDirectoryPath
            return Configuration(appURL: URL(fileURLWithPath: root)
                .appendingPathComponent(".build/InklessSPP.app"))
        }
    }

    static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func validate(_ result: Result, for request: Request) throws {
        guard result.version == request.version, result.id == request.id,
              result.jobBytes == request.jobBytes, result.jobSHA256 == request.jobSHA256 else {
            throw PrinterError("SPP helper returned a result for a different request")
        }
        guard result.status == "complete" else {
            throw PrinterError(result.error ?? "SPP helper failed; job was not retried")
        }
        guard result.configVerified else {
            throw PrinterError("SPP helper did not confirm the printer's CONFIG response")
        }
        if request.action == "print" {
            guard result.bytesWritten == request.jobBytes, result.completion else {
                throw PrinterError("SPP helper did not confirm all bytes and print completion")
            }
        } else {
            guard result.bytesWritten == 0, !result.completion else {
                throw PrinterError("SPP probe returned an unexpected print result")
            }
        }
    }

    static func send(
        job: Data?, address: String? = nil, name: String = "PM290",
        profile: String = "pm290", configuration: Configuration = .live()
    ) async throws {
        try Task.checkCancellation()
        if let job, job.isEmpty { throw PrinterError("SPP job is empty") }
        let manager = FileManager.default
        guard manager.fileExists(atPath: configuration.appURL.path) else {
            throw PrinterError("SPP helper is missing; run make")
        }
        let id = UUID().uuidString
        let directory = configuration.temporaryRoot.appendingPathComponent("inkless-spp-\(id)")
        try manager.createDirectory(at: directory, withIntermediateDirectories: false,
                                    attributes: [.posixPermissions: 0o700])
        defer { try? manager.removeItem(at: directory) }
        let jobURL = directory.appendingPathComponent("job.bin")
        if let job { try job.write(to: jobURL, options: .atomic) }
        let resultURL = directory.appendingPathComponent("result.json")
        let request = Request(
            version: 1, id: id, action: job == nil ? "probe" : "print",
            address: address, name: name, parentPID: getpid(),
            jobPath: job == nil ? nil : jobURL.path, jobBytes: job?.count ?? 0,
            jobSHA256: job.map(digest) ?? "", resultPath: resultURL.path,
            profile: profile
        )
        let requestURL = directory.appendingPathComponent("request.json")
        try JSONEncoder().encode(request).write(to: requestURL, options: .atomic)
        let stdoutURL = directory.appendingPathComponent("stdout.log")
        let stderrURL = directory.appendingPathComponent("stderr.log")
        let process = Process()
        process.executableURL = configuration.launcherURL
        process.arguments = [
            "-W", "-n", "-g", "--stdout", stdoutURL.path, "--stderr", stderrURL.path,
            configuration.appURL.path, "--args", "--request", requestURL.path,
        ]
        // open has no useful child exit status. Its own small diagnostics go to
        // files as well, avoiding unread pipes while the app waits for permission.
        let launchLog = directory.appendingPathComponent("launch.log")
        _ = manager.createFile(atPath: launchLog.path, contents: nil)
        let launchHandle = try FileHandle(forWritingTo: launchLog)
        defer { try? launchHandle.close() }
        process.standardOutput = launchHandle
        process.standardError = launchHandle
        try Task.checkCancellation()
        try process.run()
        do {
            let deadline = ContinuousClock.now + .seconds(configuration.timeout)
            while process.isRunning {
                try Task.checkCancellation()
                guard ContinuousClock.now < deadline else {
                    throw PrinterError("SPP helper timed out; no automatic retry")
                }
                try await Task.sleep(for: .milliseconds(25))
            }
        } catch {
            if process.isRunning { process.terminate() }
            throw error
        }
        guard process.terminationStatus == 0 else {
            throw PrinterError("could not launch SPP helper (\(process.terminationStatus))")
        }
        guard let encoded = try? Data(contentsOf: resultURL) else {
            throw PrinterError("SPP helper exited without a result; job was not retried")
        }
        let result: Result
        do { result = try JSONDecoder().decode(Result.self, from: encoded) }
        catch { throw PrinterError("SPP helper returned an invalid result; job was not retried") }
        try validate(result, for: request)
    }
}
