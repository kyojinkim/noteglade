import WebKit

@MainActor
final class DashboardSchemeHandler: NSObject, WKURLSchemeHandler {
  private let policy: DashboardPolicy
  private let html: Data
  private let sdk: Data
  private let request: (String, String) -> Void
  private let cancel: (String) -> Void
  private var active = true
  var verified = false
  private var attempts = 128
  private var waiting = [(task: WKURLSchemeTask, path: String, mime: String)]()
  private var budget = 32 * 1024 * 1024
  private var pending = [String: (task: WKURLSchemeTask, mime: String)]()

  init(policy: DashboardPolicy, html: String, sdk: Data, request: @escaping (String, String) -> Void,
       cancel: @escaping (String) -> Void) {
    self.policy = policy
    self.html = Data(html.utf8)
    self.sdk = sdk
    self.request = request
    self.cancel = cancel
  }

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    guard active, let url = task.request.url, task.request.httpMethod == "GET" else {
      task.didFailWithError(URLError(.cancelled))
      return
    }
    if !verified && url == policy.wrapper {
      respond(task, Data(policy.wrapperHTML.utf8), "text/html; charset=utf-8", DashboardPolicy.wrapperPolicy)
    } else if !verified && url == policy.probe {
      respond(task, Data(DashboardPolicy.probeHTML.utf8), "text/html; charset=utf-8", DashboardPolicy.documentPolicy)
    } else if !verified {
      task.didFailWithError(URLError(.noPermissionsToReadFile))
    } else if url == policy.page {
      respond(task, html, "text/html; charset=utf-8", DashboardPolicy.documentPolicy)
    } else if url == policy.sdk {
      respond(task, sdk, "text/javascript; charset=utf-8")
    } else if let path = policy.relativePath(url),
              let mime = DashboardPolicy.types[(path as NSString).pathExtension.lowercased()],
              pending.count + waiting.count < 64, attempts > 0, budget > 0 {
      attempts -= 1
      waiting.append((task, path, mime))
      drain()
    } else {
      task.didFailWithError(URLError(.resourceUnavailable))
    }
  }

  // Bound simultaneous downloads and base64 transfers on memory-limited phones.
  private func drain() {
    while active && pending.count < 4 && !waiting.isEmpty {
      let (task, path, mime) = waiting.removeFirst()
      guard budget > 0 else {
        task.didFailWithError(URLError(.dataLengthExceedsMaximum))
        continue
      }
      let id = UUID().uuidString
      pending[id] = (task, mime)
      request(id, path)
      // A changed module may wait for the same five-minute consent sheet
      // as a note request before its bytes can be delivered to WebKit.
      DispatchQueue.main.asyncAfter(deadline: .now() + (mime == "text/javascript" ? 330 : 30)) { [weak self] in
        guard let self, let expired = self.pending.removeValue(forKey: id) else { return }
        self.cancel(id)
        expired.task.didFailWithError(URLError(.timedOut))
        self.drain()
      }
    }
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
    if let id = pending.first(where: { $0.value.task === task })?.key {
      pending.removeValue(forKey: id)
      cancel(id)
      drain()
    } else {
      waiting.removeAll { $0.task === task }
    }
  }

  func supply(_ id: String, mime: String, encoded: String) {
    guard active, let resource = pending.removeValue(forKey: id) else { return }
    defer { drain() }
    guard mime == resource.mime, encoded.utf8.count <= 11_184_812,
          let bytes = Data(base64Encoded: encoded), !bytes.isEmpty,
          bytes.count <= min(8 * 1024 * 1024, budget) else {
      resource.task.didFailWithError(URLError(.cannotDecodeContentData))
      return
    }
    budget -= bytes.count
    respond(resource.task, bytes, mime)
  }

  func invalidate() {
    active = false
    let ids = Array(pending.keys)
    waiting.removeAll()
    pending.removeAll()
    ids.forEach(cancel)
  }

  private func respond(_ task: WKURLSchemeTask, _ data: Data, _ mime: String,
                       _ csp: String = "default-src 'none'; sandbox") {
    let headers = [
      "Content-Type": mime, "Content-Length": String(data.count), "Cache-Control": "no-store",
      "Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), display-capture=()",
      "Referrer-Policy": "no-referrer", "X-DNS-Prefetch-Control": "off",
      "Access-Control-Allow-Origin": "*"
    ]
    guard let url = task.request.url, let response = HTTPURLResponse(
      url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) else {
      task.didFailWithError(URLError(.badServerResponse))
      return
    }
    task.didReceive(response)
    task.didReceive(data)
    task.didFinish()
  }
}
