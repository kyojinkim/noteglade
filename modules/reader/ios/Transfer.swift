import CryptoKit
import ExpoModulesCore
import Foundation
import ImageIO
import PDFKit

struct RequestOptions: Record {
  @Field var url: String = ""
  @Field var compressListing: Bool = false
  @Field var token: String?
  @Field var body: String?
  @Field var limit: Int = 0
  @Field var digest: String?
  @Field var kind: String?
}

// URLSession serializes the delegate callbacks for each transfer.
final class Transfer: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  let options: RequestOptions
  let promise: Promise
  let finished: () -> Void
  var bytes = Data()
  var status = 0
  var headers = [String: String]()
  var count = 0
  var limit = 0
  var failure: String?
  let handle = UUID().uuidString
  var file: FileHandle?
  var sha = SHA256()

  init(options: RequestOptions, promise: Promise, finished: @escaping () -> Void) {
    self.options = options
    self.promise = promise
    self.finished = finished
  }

  // Only a proxy sends an error page of this size.
  var tooLarge: String { status != 200 ? "NETWORK" : options.kind == nil ? "LIMIT" : "INTEGRITY" }

  // Never replay an authorization header or a sign-in body on a redirect.
  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                  didReceive response: URLResponse,
                  completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    guard let http = response as? HTTPURLResponse else { completionHandler(.cancel); return }
    status = http.statusCode
    for key in ["set-auth-token", "retry-after", "x-baalda-cursor", "x-baalda-docs", "x-baalda-bytes"] {
      headers[key] = http.value(forHTTPHeaderField: key)
    }
    limit = status == 200 ? options.limit : 65536
    if response.expectedContentLength > limit {
      failure = tooLarge
      completionHandler(.cancel)
      return
    }
    if options.kind != nil && status == 200 {
      do {
        try FileManager.default.createDirectory(at: MediaFiles.directory, withIntermediateDirectories: true)
        let url = MediaFiles.location(handle)!
        try Data().write(to: url, options: [.withoutOverwriting, .completeFileProtection])
        file = try FileHandle(forWritingTo: url)
      } catch {
        failure = outOfSpace(error) ? "FULL" : "STORAGE"
        completionHandler(.cancel)
        return
      }
    }
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    count += data.count
    guard count <= limit else {
      failure = tooLarge
      dataTask.cancel()
      return
    }
    if let file {
      do {
        try file.write(contentsOf: data)
        sha.update(data: data)
      } catch {
        failure = outOfSpace(error) ? "FULL" : "STORAGE"
        dataTask.cancel()
      }
    } else {
      bytes.append(data)
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    defer { finished() }
    let url = MediaFiles.location(handle)!
    do { try file?.close() } catch { failure = outOfSpace(error) ? "FULL" : "STORAGE" }
    if let urlError = error as? URLError, urlError.code == .timedOut { failure = "TIMEOUT" }
    var result: [String: Any] = ["status": status, "headers": headers, "bytes": bytes]
    if file != nil && error == nil && failure == nil {
      let hex = sha.finalize().map { String(format: "%02x", $0) }.joined()
      if count != options.limit || hex != options.digest {
        failure = "INTEGRITY"
      } else if options.kind == "asset" {
        result["handle"] = handle
      } else if options.kind == "pdf" {
        if let pdf = PDFDocument(url: url), !pdf.isLocked, pdf.pageCount > 0 {
          result["handle"] = handle
        } else { failure = "MEDIA" }
      } else if let source = CGImageSourceCreateWithURL(url as CFURL, nil),
                let type = CGImageSourceGetType(source) as String?,
                ["public.jpeg", "public.png", "public.heic", "public.heif", "com.compuserve.gif", "org.webmproject.webp", "public.webp"].contains(type),
                CGImageSourceGetStatus(source) == .statusComplete,
                CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceThumbnailMaxPixelSize: 64
                ] as CFDictionary) != nil {
        result["handle"] = handle
      } else { failure = "MEDIA" }
    }
    guard error == nil, failure == nil else {
      try? FileManager.default.removeItem(at: url)
      promise.reject(failure ?? "NETWORK", "Transfer failed")
      return
    }
    promise.resolve(result)
  }
}
