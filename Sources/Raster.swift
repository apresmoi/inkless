import AppKit
import CoreText
import Foundation

enum Raster {
    static let defaultWidth = 384

    static func fromInput(_ raw: String, width: Int, invert: Bool) throws -> (bytesPerRow: Int, height: Int, data: Data) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed == "-" {
            let stdin = FileHandle.standardInput.readDataToEndOfFile()
            if let img = NSImage(data: stdin) {
                return try fromImage(img, width: width, invert: invert)
            }
            guard let text = String(data: stdin, encoding: .utf8) else {
                throw PrinterError("stdin is neither an image nor UTF-8 text")
            }
            return fromText(text, width: width, invert: invert)
        }
        if FileManager.default.fileExists(atPath: raw), let img = NSImage(contentsOfFile: raw) {
            return try fromImage(img, width: width, invert: invert)
        }
        if FileManager.default.fileExists(atPath: raw),
           let text = try? String(contentsOfFile: raw, encoding: .utf8),
           !text.contains("\0") {
            return fromText(text, width: width, invert: invert)
        }
        return fromText(raw.replacingOccurrences(of: "\\n", with: "\n"), width: width, invert: invert)
    }

    /// Paint each glyph into a fixed cell via Core Text (no NSImage / main-thread).
    static func fromText(_ text: String, width: Int, invert: Bool) -> (bytesPerRow: Int, height: Int, data: Data) {
        var lines = text.replacingOccurrences(of: "\r\n", with: "\n")
            .split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
            .map(String.init)
        while let last = lines.last, last.trimmingCharacters(in: .whitespaces).isEmpty {
            lines.removeLast()
        }
        while let first = lines.first, first.trimmingCharacters(in: .whitespaces).isEmpty {
            lines.removeFirst()
        }
        if lines.isEmpty { lines = [" "] }

        let cols = max(1, lines.map(\.count).max() ?? 1)
        let rows = max(1, lines.count)
        let cellW = max(10, min(16, width / cols))
        let cellH = cellW * 2
        let gridW = cols * cellW
        let gridH = rows * cellH
        let originX = max(0, (width - gridW) / 2)
        let pad = 16
        let height = max(80, gridH + pad * 2)
        let originY = pad

        var gray = [Float](repeating: 255, count: width * height)
        let font = CTFontCreateWithName("Menlo" as CFString, CGFloat(cellH) * 0.82, nil)
        let white = CGColor(gray: 1, alpha: 1)
        let black = CGColor(gray: 0, alpha: 1)

        for (r, line) in lines.enumerated() {
            let chars = Array(line)
            for c in 0..<cols {
                let ch = c < chars.count ? chars[c] : " "
                if ch == " " { continue }
                let px = originX + c * cellW
                let py = originY + r * cellH
                stampGlyph(ch, font: font, into: &gray, width: width, height: height,
                           x: px, y: py, cellW: cellW, cellH: cellH, black: black, white: white)
            }
        }
        dilate(&gray, width: width, height: height, radius: 2)
        return packGray(gray, width: width, height: height, invert: invert, dither: false)
    }

    static func blackCount(_ raster: (bytesPerRow: Int, height: Int, data: Data)) -> Int {
        raster.data.reduce(0) { $0 + $1.nonzeroBitCount }
    }

    static func writePBM(_ raster: (bytesPerRow: Int, height: Int, data: Data), to path: String) throws {
        let w = raster.bytesPerRow * 8
        var out = Data("P4\n\(w) \(raster.height)\n".utf8)
        out.append(raster.data)
        try out.write(to: URL(fileURLWithPath: path))
    }

    static func fromImage(_ image: NSImage, width: Int, invert: Bool) throws -> (bytesPerRow: Int, height: Int, data: Data) {
        guard image.size.width > 0, image.size.height > 0 else {
            throw PrinterError("empty image")
        }
        return pack(image: image, width: width, invert: invert, dither: true)
    }

    private static func stampGlyph(
        _ ch: Character, font: CTFont, into gray: inout [Float],
        width: Int, height: Int, x: Int, y: Int, cellW: Int, cellH: Int,
        black: CGColor, white: CGColor
    ) {
        var rgba = [UInt8](repeating: 255, count: cellW * cellH * 4)
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: &rgba,
            width: cellW,
            height: cellH,
            bitsPerComponent: 8,
            bytesPerRow: cellW * 4,
            space: cs,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return }
        ctx.setFillColor(white)
        ctx.fill(CGRect(x: 0, y: 0, width: cellW, height: cellH))
        ctx.setAllowsAntialiasing(false)
        ctx.setShouldAntialias(false)
        ctx.setShouldSmoothFonts(false)
        ctx.textMatrix = .identity
        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: NSColor.black,
        ]
        let ns = NSAttributedString(string: String(ch), attributes: attrs)
        let line = CTLineCreateWithAttributedString(ns)
        let bounds = CTLineGetBoundsWithOptions(line, [.useGlyphPathBounds])
        let tx = (CGFloat(cellW) - bounds.width) / 2 - bounds.minX
        let ty = (CGFloat(cellH) - bounds.height) / 2 - bounds.minY
        ctx.textPosition = CGPoint(x: tx, y: ty)
        ctx.setFillColor(black)
        CTLineDraw(line, ctx)
        for j in 0..<cellH {
            for i in 0..<cellW {
                let gx = x + i
                let gy = y + j
                if gx < 0 || gy < 0 || gx >= width || gy >= height { continue }
                let o = ((cellH - 1 - j) * cellW + i) * 4
                let v = 0.299 * Float(rgba[o]) + 0.587 * Float(rgba[o + 1]) + 0.114 * Float(rgba[o + 2])
                if v < gray[gy * width + gx] { gray[gy * width + gx] = v }
            }
        }
    }

    private static func dilate(_ gray: inout [Float], width: Int, height: Int, radius: Int) {
        if radius <= 0 { return }
        let src = gray
        for y in 0..<height {
            for x in 0..<width {
                var m: Float = 255
                for dy in -radius...radius {
                    for dx in -radius...radius {
                        let xx = x + dx, yy = y + dy
                        if xx >= 0, yy >= 0, xx < width, yy < height {
                            m = min(m, src[yy * width + xx])
                        }
                    }
                }
                gray[y * width + x] = m
            }
        }
    }

    private static func packGray(
        _ gray: [Float], width: Int, height: Int, invert: Bool, dither: Bool
    ) -> (bytesPerRow: Int, height: Int, data: Data) {
        let bytesPerRow = (width + 7) / 8
        let bits = dither
            ? floydSteinberg(gray, width: width, height: height)
            : threshold(gray, width: width, height: height)
        var out = Data(count: bytesPerRow * height)
        out.withUnsafeMutableBytes { buf in
            let dst = buf.bindMemory(to: UInt8.self)
            for y in 0..<height {
                for x in 0..<width {
                    let on = bits[y * width + x]
                    let black = invert ? !on : on
                    if black {
                        dst[y * bytesPerRow + x / 8] |= 0x80 >> (x % 8)
                    }
                }
            }
        }
        return (bytesPerRow, height, out)
    }

    /// Native 384-dot chart: 1/2/4/8px rules, 8px checker, filled/hollow squares, diagonals.
    static func calibration(width: Int = 384, height: Int = 240) -> (bytesPerRow: Int, height: Int, data: Data) {
        var gray = [Float](repeating: 255, count: width * height)
        func ink(_ x: Int, _ y: Int) {
            if x >= 0, y >= 0, x < width, y < height { gray[y * width + x] = 0 }
        }
        func hLine(y: Int, t: Int, x0: Int = 8, x1: Int? = nil) {
            let x1 = x1 ?? (width - 9)
            for dy in 0..<t {
                for x in x0...x1 { ink(x, y + dy) }
            }
        }
        func vLine(x: Int, t: Int, y0: Int, y1: Int) {
            for dx in 0..<t {
                for y in y0...y1 { ink(x + dx, y) }
            }
        }
        func fillRect(x: Int, y: Int, w: Int, h: Int) {
            for yy in y..<(y + h) {
                for xx in x..<(x + w) { ink(xx, yy) }
            }
        }
        func strokeRect(x: Int, y: Int, w: Int, h: Int, t: Int) {
            fillRect(x: x, y: y, w: w, h: t)
            fillRect(x: x, y: y + h - t, w: w, h: t)
            fillRect(x: x, y: y, w: t, h: h)
            fillRect(x: x + w - t, y: y, w: t, h: h)
        }

        fillRect(x: 0, y: 0, w: width, h: 3)
        fillRect(x: 0, y: height - 3, w: width, h: 3)
        vLine(x: 0, t: 3, y0: 0, y1: height - 1)
        vLine(x: width - 3, t: 3, y0: 0, y1: height - 1)

        hLine(y: 12, t: 1)
        hLine(y: 20, t: 2)
        hLine(y: 30, t: 4)
        hLine(y: 42, t: 8)

        let cy = 60
        for y in 0..<64 {
            for x in 0..<96 {
                if ((x / 8) + (y / 8)) % 2 == 0 { ink(12 + x, cy + y) }
            }
        }
        fillRect(x: 120, y: cy, w: 64, h: 64)
        strokeRect(x: 196, y: cy, w: 64, h: 64, t: 2)
        vLine(x: 276, t: 1, y0: cy, y1: cy + 63)
        vLine(x: 284, t: 2, y0: cy, y1: cy + 63)
        vLine(x: 294, t: 4, y0: cy, y1: cy + 63)
        vLine(x: 306, t: 8, y0: cy, y1: cy + 63)
        for x in stride(from: 320, to: width - 8, by: 8) {
            vLine(x: x, t: 1, y0: cy, y1: cy + 63)
        }

        for i in 0..<(width - 16) {
            ink(8 + i, 136 + i * 80 / (width - 16))
            ink(8 + i, 136 + i * 80 / (width - 16) + 1)
        }

        for x in stride(from: 8, to: width - 8, by: 16) {
            vLine(x: x, t: 1, y0: 220, y1: height - 8)
        }

        return packGray(gray, width: width, height: height, invert: false, dither: false)
    }

    static func testCard(width: Int) -> (bytesPerRow: Int, height: Int, data: Data) {
        let text = """
        glyphcss
        PM290 CLI

        384px  203dpi
        \(Date().formatted(date: .abbreviated, time: .shortened))
        """
        return fromText(text, width: width, invert: false)
    }

    private static func pack(image: NSImage, width: Int, invert: Bool, dither: Bool = true) -> (bytesPerRow: Int, height: Int, data: Data) {
        let srcW = max(image.size.width, 1)
        let srcH = max(image.size.height, 1)
        let height = max(8, Int(round(srcH * CGFloat(width) / srcW)))
        let bytesPerRow = (width + 7) / 8

        let gray = grayscale(image: image, width: width, height: height)
        let bits = dither
            ? floydSteinberg(gray, width: width, height: height)
            : threshold(gray, width: width, height: height)

        var out = Data(count: bytesPerRow * height)
        out.withUnsafeMutableBytes { buf in
            let dst = buf.bindMemory(to: UInt8.self)
            for y in 0..<height {
                for x in 0..<width {
                    let on = bits[y * width + x]
                    let black = invert ? !on : on
                    if black {
                        dst[y * bytesPerRow + x / 8] |= 0x80 >> (x % 8)
                    }
                }
            }
        }
        return (bytesPerRow, height, out)
    }

    private static func grayscale(image: NSImage, width: Int, height: Int) -> [Float] {
        let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: width,
            pixelsHigh: height,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: width * 4,
            bitsPerPixel: 32
        )!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSColor.white.setFill()
        NSRect(x: 0, y: 0, width: width, height: height).fill()
        image.draw(
            in: NSRect(x: 0, y: 0, width: width, height: height),
            from: .zero,
            operation: .sourceOver,
            fraction: 1
        )
        NSGraphicsContext.restoreGraphicsState()

        var gray = [Float](repeating: 255, count: width * height)
        guard let data = rep.bitmapData else { return gray }
        for y in 0..<height {
            for x in 0..<width {
                let i = (y * width + x) * 4
                let r = Float(data[i])
                let g = Float(data[i + 1])
                let b = Float(data[i + 2])
                gray[y * width + x] = 0.299 * r + 0.587 * g + 0.114 * b
            }
        }
        return gray
    }

    private static func threshold(_ src: [Float], width: Int, height: Int) -> [Bool] {
        var out = [Bool](repeating: false, count: width * height)
        for i in 0..<src.count { out[i] = src[i] < 160 }
        return out
    }

    private static func floydSteinberg(_ src: [Float], width: Int, height: Int) -> [Bool] {
        var g = src
        var out = [Bool](repeating: false, count: width * height)
        func add(_ x: Int, _ y: Int, _ v: Float) {
            if x >= 0, x < width, y >= 0, y < height {
                g[y * width + x] += v
            }
        }
        for y in 0..<height {
            for x in 0..<width {
                let i = y * width + x
                let old = g[i]
                let black = old < 128
                out[i] = black
                let neu: Float = black ? 0 : 255
                let err = old - neu
                add(x + 1, y, err * 7 / 16)
                add(x - 1, y + 1, err * 3 / 16)
                add(x, y + 1, err * 5 / 16)
                add(x + 1, y + 1, err * 1 / 16)
            }
        }
        return out
    }
}
