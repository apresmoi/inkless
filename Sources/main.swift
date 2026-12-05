import Darwin
import Foundation

@main
enum Inkless {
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
                args, valueOptions: ["--address", "--name", "--printer"], booleanOptions: []
            )
            if positional(args) != nil {
                throw PrinterError("spp does not take a positional argument")
            }
            let model = try printerModel(args)
            try await SPP.send(job: nil, address: flagValue(args, "--address"),
                               name: flagValue(args, "--name") ?? model.defaultName,
                               profile: model.profile)
            print("spp: \(model.handshake) confirmed; no print sent")
        case "print":
            try validateOptions(
                args,
                valueOptions: ["--address", "--name", "--width", "--export-job", "--printer"],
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
            inkless — PM290 and HP6-C label printers over Classic Bluetooth SPP

            ./inkless spp [--printer pm290|hp6] [--address XX:XX:XX:XX:XX:XX] [--name PM290]
            ./inkless print <file.png|file.txt|-|text> [--dark|--light] [--width 384] [--invert]
            ./inkless print <file.png|file.txt|-|text> --printer hp6 [--dark|--light] [--invert]
            ./inkless print <file.png|file.txt|-|text> --dry
            ./inkless print <file.png|file.txt|-|text> --export-job <output.bin>

            --printer hp6 prints the 36x12 mm HP6-C label; artwork is fitted and
            turned a quarter turn, so --width does not apply.
            --dry writes a PBM preview without connecting.
            --export-job writes the complete SPP job without connecting.
            Printing requires the printer paired in Mac Bluetooth settings.
            Close the phone's printer app before connecting from the Mac.
            First launch asks for Bluetooth permission.
            """
        )
    }

    /// Printer selection. PM290 stays the default so existing commands and the
    /// skill keep working unchanged.
    enum Model: String {
        case pm290
        case hp6

        var defaultName: String { self == .hp6 ? "HP6-C" : "PM290" }
        var profile: String { rawValue }
        var handshake: String { self == .hp6 ? "serial-number reply" : "CONFIG response" }
    }

    static func printerModel(_ args: [String]) throws -> Model {
        guard let raw = flagValue(args, "--printer") else { return .pm290 }
        guard let model = Model(rawValue: raw.lowercased()) else {
            throw PrinterError("--printer takes pm290 or hp6")
        }
        return model
    }

    static func cmdPrint(input: String, args: [String]) async throws {
        if try printerModel(args) == .hp6 {
            try await cmdPrintHp6(input: input, args: args)
            return
        }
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
        let rasterOutput = ProcessInfo.processInfo.environment["INKLESS_PBM_OUTPUT"]
            ?? "/tmp/inkless/last.pbm"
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

    /// HP6-C prints a fixed 36 x 12 mm landscape label, so artwork is fitted to
    /// the label instead of taking a free pixel width like the PM290's roll.
    static func cmdPrintHp6(input: String, args: [String]) async throws {
        if flagValue(args, "--width") != nil {
            throw PrinterError("--width is PM290 only; the HP6-C label is a fixed size")
        }
        let invert = args.contains("--invert")
        let probe = try Raster.fromInput(input, width: Hp6.widthDots, invert: invert)
        let width = Hp6.fitWidth(
            aspectRatio: Double(probe.bytesPerRow * 8) / Double(max(1, probe.height)))
        let landscape = try Raster.fromInput(input, width: width, invert: invert)
        let ink = Raster.blackCount(landscape)
        print("raster \(landscape.bytesPerRow * 8)x\(landscape.height)  black=\(ink)")
        let rasterOutput = ProcessInfo.processInfo.environment["INKLESS_PBM_OUTPUT"]
            ?? "/tmp/inkless/last.pbm"
        try Raster.writePBM(landscape, to: rasterOutput)
        if ink < 80 {
            throw PrinterError("raster is almost empty (\(ink) black pixels) — not sending")
        }

        let rows = try Hp6.rasterRows(
            landscape: landscape.data, bytesPerRow: landscape.bytesPerRow,
            height: landscape.height
        )
        let density = Hp6.density(dark: args.contains("--dark"), light: args.contains("--light"))
        let job = Hp6.job(raster: rows, density: density)

        if let exportPath = flagValue(args, "--export-job") {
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

        print("hp6 label \(Hp6.defaultRows)x\(Hp6.widthDots)  \(job.count)b  density=\(density)")
        try await SPP.send(job: job, address: flagValue(args, "--address"),
                           name: flagValue(args, "--name") ?? Model.hp6.defaultName,
                           profile: Model.hp6.profile)
        print("done — SPP print completion confirmed")
    }

    static func positional(_ args: [String]) -> String? {
        let valueFlags = Set(["--address", "--name", "--width", "--export-job", "--printer"])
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
