import Foundation

/// HP6-C (12 mm label maker) speaks a framed binary protocol over the same
/// Classic SPP transport as the PM290's TSPL text, so only the job bytes and
/// the handshake differ. Framing and job shape come from vendor-app SPP
/// captures; see RESEARCH.md.
enum Hp6 {
    /// Printhead width: 96 dots across the tape, one row per 12 bytes.
    static let rowBytes = 12
    static let widthDots = rowBytes * 8
    /// A 36 mm label at 8 dots/mm. Longer rasters run off the label's end.
    static let defaultRows = 288
    /// Landscape artwork, i.e. the label as it reads: 288 x 96 dots.
    static let landscapeWidth = defaultRows

    /// The vendor app's three density levels. The printer takes the value.
    static func density(dark: Bool, light: Bool) -> Int {
        dark ? 13 : light ? 5 : 9
    }

    /// `64 cmd seq len16le payload 00 00 00 00 9b`. The four zero bytes are the
    /// checksum field; the printer accepts zeros from the app and from us, and
    /// only its own replies carry a real checksum plus a `34 12` magic.
    static func frame(command: UInt8, sequence: UInt8, payload: Data = Data()) -> Data {
        precondition(payload.count <= 0xFFFF, "HP6 payload exceeds one frame")
        var frame = Data([0x64, command, sequence])
        frame.append(UInt8(payload.count & 0xFF))
        frame.append(UInt8(payload.count >> 8))
        frame.append(payload)
        frame.append(contentsOf: [0x00, 0x00, 0x00, 0x00, 0x9B])
        return frame
    }

    /// Serial-number query. Its `f2` reply is the handshake the helper waits for
    /// before sending a job, the way `CONFIG?` works for the PM290.
    static func serialQuery(sequence: UInt8 = 1) -> Data {
        frame(command: 0x12, sequence: sequence)
    }

    /// Speed, density, start, raster, end — the vendor app's exact order. The
    /// raster is sent as-is: this printer burns 1 bits, so unlike TSPL there is
    /// no inversion anywhere on the way out.
    static func job(raster: Data, density: Int = 9, firstSequence: UInt8 = 1) -> Data {
        precondition(raster.count % rowBytes == 0, "HP6 raster is not whole rows")
        precondition((0...255).contains(density), "HP6 density must fit one byte")
        var sequence = firstSequence
        var job = Data()
        func append(_ command: UInt8, _ payload: [UInt8]) {
            job.append(frame(command: command, sequence: sequence, payload: Data(payload)))
            sequence = sequence &+ 1
        }
        append(0x0A, [25])                  // speed, the app's fixed value for HP6-C
        append(0x09, [UInt8(density)])
        append(0x03, [0x02, 0x20, 0x03])    // start of job
        append(0x02, [0x0B, 0x00])          // paper/mode selector, as captured
        // 288-byte chunks = 24 whole rows, matching the app. The printer takes
        // the raster as a stream, so a short final chunk is fine.
        var offset = 0
        while offset < raster.count {
            let count = min(288, raster.count - offset)
            job.append(frame(command: 0x00, sequence: sequence,
                             payload: raster.subdata(in: offset..<(offset + count))))
            sequence = sequence &+ 1
            offset += count
        }
        append(0x03, [0x01, 0x20, 0x03])    // end of job
        return job
    }

    /// Fit artwork into the 288 x 96 landscape label, centred, then turn it a
    /// quarter turn into the printer's row order: row 0 is the label's trailing
    /// edge, and each row runs across the tape.
    ///
    /// `bytesPerRow`/`height` describe landscape artwork with 1 = black, the
    /// same polarity `Raster` produces.
    static func rasterRows(
        landscape: Data, bytesPerRow: Int, height: Int, rows: Int = defaultRows
    ) throws -> Data {
        guard bytesPerRow > 0, height > 0 else { throw PrinterError("empty raster") }
        guard bytesPerRow * 8 <= rows else {
            throw PrinterError(
                "artwork is \(bytesPerRow * 8) dots long; the label holds \(rows)")
        }
        guard height <= widthDots else {
            throw PrinterError(
                "artwork is \(height) dots tall; the label holds \(widthDots)")
        }
        let offsetX = (rows - bytesPerRow * 8) / 2
        let offsetY = (widthDots - height) / 2
        var out = Data(count: rowBytes * rows)
        out.withUnsafeMutableBytes { (destination: UnsafeMutableRawBufferPointer) in
            landscape.withUnsafeBytes { (source: UnsafeRawBufferPointer) in
                for y in 0..<height {
                    for x in 0..<(bytesPerRow * 8) {
                        let byte = source[y * bytesPerRow + x / 8]
                        guard byte & (0x80 >> UInt8(x % 8)) != 0 else { continue }
                        // Quarter turn: landscape x runs back along the rows,
                        // landscape y runs across the tape.
                        let row = rows - 1 - (x + offsetX)
                        let column = y + offsetY
                        destination[row * rowBytes + column / 8] |= 0x80 >> UInt8(column % 8)
                    }
                }
            }
        }
        return out
    }

    /// The width to rasterise artwork at so it fits the label both ways.
    static func fitWidth(aspectRatio: Double, rows: Int = defaultRows) -> Int {
        guard aspectRatio > 0 else { return rows }
        return max(8, min(rows, Int((Double(widthDots) * aspectRatio).rounded())))
    }
}
