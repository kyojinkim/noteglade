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
  // A full disk leaves a copy in memory, so ask here for what a handle holds.
  static func source(_ handle: String) -> CGImageSource? {
    if let copy = OfflineMemory.data(handle) { return CGImageSourceCreateWithData(copy as CFData, nil) }
    return location(handle).flatMap { CGImageSourceCreateWithURL($0 as CFURL, nil) }
  }
  static func document(_ handle: String) -> PDFDocument? {
    if let copy = OfflineMemory.data(handle) { return PDFDocument(data: copy) }
    return location(handle).flatMap { PDFDocument(url: $0) }
  }
  static func size(_ handle: String) -> Int? {
    if let copy = OfflineMemory.data(handle) { return copy.count }
    return (try? location(handle)?.resourceValues(forKeys: [.fileSizeKey]))?.fileSize
  }
  static func bytes(_ handle: String) throws -> Data {
    if let copy = OfflineMemory.data(handle) { return copy }
    guard let url = location(handle) else { throw OfflineFailure.missing }
    return try Data(contentsOf: url, options: .mappedIfSafe)
  }
  static func discard(_ handle: String) {
    OfflineMemory.discard(handle)
    if let url = location(handle) { try? FileManager.default.removeItem(at: url) }
  }
  static func clear() throws {
    OfflineMemory.clear()
    if FileManager.default.fileExists(atPath: directory.path) {
      try FileManager.default.removeItem(at: directory)
    }
  }

  // Only an already verified, app-owned handle may supply a preview. No file is written.
  static func thumbnail(_ handle: String) -> String? {
    let image: UIImage
    if let source = source(handle),
       CGImageSourceGetType(source) as String? != "com.adobe.pdf",
       let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, [
         kCGImageSourceCreateThumbnailFromImageAlways: true,
         kCGImageSourceCreateThumbnailWithTransform: true,
         kCGImageSourceThumbnailMaxPixelSize: 360
       ] as CFDictionary) {
      image = UIImage(cgImage: thumb)
    } else if let page = document(handle)?.page(at: 0) {
      image = page.thumbnail(of: CGSize(width: 180, height: 180), for: .cropBox)
    } else {
      return nil
    }
    guard let bytes = image.jpegData(compressionQuality: 0.75), bytes.count <= 65536 else { return nil }
    return bytes.base64EncodedString()
  }
}
