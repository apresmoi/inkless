import Foundation

struct PrinterError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

enum PrintJob {
    static func tspl(_ lines: [String]) -> Data {
        let text = lines.map { $0.hasSuffix("\r\n") ? $0 : $0 + "\r\n" }.joined()
        return Data(text.utf8)
    }

    static func tsplParts(
        widthBytes: Int, height: Int, bitmap: Data, density: Int
    ) -> (header: Data, bitmap: Data, trailer: Data) {
        let page = Data(bitmap.map { ~$0 })
        let heightMillimeters = tsplHeightMillimeters(height)
        let header = tspl([
            "SIZE 54.0 mm,\(heightMillimeters) mm",
            "DIRECTION 0,0",
            "DENSITY \(density)",
            "CLS",
            "PRINT 1",
        ]) + Data("BITMAP 0,0,\(widthBytes),\(height),1,".utf8)
        let trailer = Data("ALLEND\r\n\r\n".utf8)
        return (header, page, trailer)
    }

    static func tsplHeightMillimeters(_ heightDots: Int) -> String {
        precondition(heightDots >= 0, "bitmap height must be non-negative")
        let fractions = [".0", ".125", ".25", ".375", ".5", ".625", ".75", ".875"]
        return "\(heightDots / 8)\(fractions[heightDots % 8])"
    }

    static func tsplParts(
        bytesPerRow: Int, height: Int, bitmap: Data, density: Int = 10
    ) -> (header: Data, bitmap: Data, trailer: Data) {
        let widthBytes = 48
        var page = Data(count: widthBytes * height)
        if bytesPerRow == widthBytes {
            let count = min(page.count, bitmap.count)
            page.replaceSubrange(0..<count, with: bitmap.prefix(count))
        } else {
            for row in 0..<height {
                let source = row * bytesPerRow
                let destination = row * widthBytes
                let count = min(widthBytes, max(0, bytesPerRow))
                if count > 0, source + count <= bitmap.count {
                    page.replaceSubrange(
                        destination..<(destination + count),
                        with: bitmap.subdata(in: source..<(source + count))
                    )
                }
            }
        }
        return tsplParts(
            widthBytes: widthBytes, height: height, bitmap: page, density: density
        )
    }
}
