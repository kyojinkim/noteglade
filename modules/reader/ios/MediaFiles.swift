import Foundation
import ImageIO
import PDFKit
import UIKit

// A file is identified by an opaque handle, never by a server-supplied path.
enum MediaFiles {
  static let directory = FileManager.default.temporaryDirectory.appendingPathComponent("ReaderMedia", isDirectory: true)
  static func location(_ handle: String) -> URL? {
    guard UUID(uuidString: handle) != nil else { return nil }
    return directory.appendingPathComponent(handle)
  }
  static func clear() throws {
    if FileManager.default.fileExists(atPath: directory.path) {
      try FileManager.default.removeItem(at: directory)
    }
  }

  // Only an already verified, app-owned handle may supply a preview. No file is written.
  static func thumbnail(_ handle: String) -> String? {
    guard let url = location(handle) else { return nil }
    let image: UIImage
    if let source = CGImageSourceCreateWithURL(url as CFURL, nil),
       CGImageSourceGetType(source) as String? != "com.adobe.pdf",
       let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, [
         kCGImageSourceCreateThumbnailFromImageAlways: true,
         kCGImageSourceCreateThumbnailWithTransform: true,
         kCGImageSourceThumbnailMaxPixelSize: 360
       ] as CFDictionary) {
      image = UIImage(cgImage: thumb)
    } else if let page = PDFDocument(url: url)?.page(at: 0) {
      image = page.thumbnail(of: CGSize(width: 180, height: 180), for: .cropBox)
    } else {
      return nil
    }
    guard let bytes = image.jpegData(compressionQuality: 0.75), bytes.count <= 65536 else { return nil }
    return bytes.base64EncodedString()
  }
}
