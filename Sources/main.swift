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
        guard let command = args.first else {
            printUsage()
            return
        }
        switch command {
        case "spp":
            try validateOptions(
                args, valueOptions: ["--address", "--name"], booleanOptions: []
            )
            if positional(args) != nil {
                throw PrinterError("spp does not take a positional argument")
            }
            try await SPP.send(job: nil, address: flagValue(args, "--address"),
                               name: flagValue(args, "--name") ?? "PM290")
            print("spp: CONFIG response confirmed; no print sent")
        case "print":
            try validateOptions(
                args,
                valueOptions: ["--address", "--name", "--width", "--export-job"],
                booleanOptions: ["--dark", "--light", "--invert", "--dry"]
            )
            guard let input = positional(args) else {
                throw PrinterError("print needs a file, '-' for stdin, or a string")
            }
            try await cmdPrint(input: input, args: args)
        case "-h", "--help", "help":
            printUsage()
        default:
            printUsage()
            throw PrinterError("unknown command \(command)")
        }
    }

    static func printUsage() {
        print(
            """
            pm290 — PM290 sticker printer over Classic Bluetooth SPP

            ./pm290 spp [--address XX:XX:XX:XX:XX:XX] [--name PM290]
            ./pm290 print <file.png|file.txt|-|text> [--dark|--light] [--width 384] [--invert]
            ./pm290 print <file.png|file.txt|-|text> --dry
            ./pm290 print <file.png|file.txt|-|text> --export-job <output.bin>

            --dry writes a PBM preview without connecting.
            --export-job writes the complete SPP job without connecting.
            Printing requires the printer paired in Mac Bluetooth settings.
            Close the phone's printer app before connecting from the Mac.
            First launch asks for Bluetooth permission.
            """
        )
    }

    static func cmdPrint(input: String, args: [String]) async throws {
        let width: Int
        if let value = flagValue(args, "--width") {
            guard let parsed = Int(value), (1...384).contains(parsed) else {
                throw PrinterError("--width needs an integer from 1 through 384")
            }
            width = parsed
        } else {
            width = 384
        }
        let invert = args.contains("--invert")
        let exportPath = flagValue(args, "--export-job")

        let raster = try Raster.fromInput(input, width: width, invert: invert)
        let ink = Raster.blackCount(raster)
        let total = raster.bytesPerRow * 8 * raster.height
        print("raster \(raster.bytesPerRow * 8)x\(raster.height)  \(raster.data.count) bytes  black=\(ink)/\(total)")
        let rasterOutput = ProcessInfo.processInfo.environment["PM290_PBM_OUTPUT"]
            ?? "/tmp/pm290/last.pbm"
        try Raster.writePBM(raster, to: rasterOutput)
        if ink < 80 {
            throw PrinterError("raster is almost empty (\(ink) black pixels) — not sending")
        }

        let density = args.contains("--dark") ? 15 : args.contains("--light") ? 6 : 10
        let parts = PrintJob.tsplParts(
            bytesPerRow: raster.bytesPerRow,
            height: raster.height,
            bitmap: raster.data,
            density: density
        )
        let job = parts.header + parts.bitmap + parts.trailer

        if let exportPath {
            let destination = URL(fileURLWithPath: exportPath)
            try FileManager.default.createDirectory(
                at: destination.deletingLastPathComponent(), withIntermediateDirectories: true
            )
            try job.write(to: destination, options: .atomic)
            print("exported \(job.count) Classic SPP bytes to \(destination.path); no Bluetooth")
            return
        }
        if args.contains("--dry") {
            print("dry run — wrote \(rasterOutput)")
            return
        }

        print("spp BITMAP \(raster.bytesPerRow * 8)x\(raster.height)  \(job.count)b  density=\(density)")
        try await SPP.send(job: job, address: flagValue(args, "--address"),
                           name: flagValue(args, "--name") ?? "PM290")
        print("done — SPP print completion confirmed")
    }

    static func positional(_ args: [String]) -> String? {
        let valueFlags = Set(["--address", "--name", "--width", "--export-job"])
        var skipNext = false
        for argument in args.dropFirst() {
            if skipNext {
                skipNext = false
                continue
            }
            if argument.hasPrefix("--") {
                skipNext = valueFlags.contains(argument)
                continue
            }
            return argument
        }
        return nil
    }

    static func flagValue(_ args: [String], _ name: String) -> String? {
        if let index = args.firstIndex(of: name), index + 1 < args.count {
            return args[index + 1]
        }
        return nil
    }

    static func validateOptions(
        _ args: [String], valueOptions: Set<String>, booleanOptions: Set<String>
    ) throws {
        var index = 1
        while index < args.count {
            let argument = args[index]
            guard argument.hasPrefix("--") else {
                index += 1
                continue
            }
            if booleanOptions.contains(argument) {
                index += 1
                continue
            }
            guard valueOptions.contains(argument) else {
                throw PrinterError("unknown option \(argument)")
            }
            guard index + 1 < args.count, !args[index + 1].hasPrefix("--") else {
                throw PrinterError("\(argument) needs a value")
            }
            index += 2
        }
    }
}
