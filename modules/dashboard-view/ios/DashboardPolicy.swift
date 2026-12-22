import Foundation

// A new address space belongs to one mounted page. The host name is visible
// to the page and is deliberately independent of the private bridge token.
struct DashboardPolicy {
  static let scheme = "baalda-view"
  static let rules = """
    [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
     {"trigger":{"url-filter":"^baalda-view://"},"action":{"type":"ignore-previous-rules"}},
     {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}}]
    """
  static let methods: Set<String> = [
    "vault.info", "vault.stats", "notes.read", "notes.list", "notes.meta", "notes.search",
    "notes.backlinks", "graph.edges", "tags.list", "properties.keys", "properties.values",
    "state.get", "state.set", "app.open", "app.openExternal"
  ]
  static let types = [
    "jpg":"image/jpeg", "jpeg":"image/jpeg", "png":"image/png", "webp":"image/webp",
    "gif":"image/gif", "avif":"image/avif", "heic":"image/heic", "heif":"image/heif",
    "svg":"image/svg+xml", "js":"text/javascript", "mjs":"text/javascript", "css":"text/css",
    "woff":"font/woff", "woff2":"font/woff2", "ttf":"font/ttf", "otf":"font/otf"
  ]
  static let documentPolicy = [
    "sandbox allow-scripts", "default-src 'none'", "base-uri 'none'", "object-src 'none'",
    "script-src 'unsafe-inline' baalda-view:", "style-src 'unsafe-inline' baalda-view:",
    "img-src data: baalda-view:", "font-src data: baalda-view:", "connect-src 'none'",
    "form-action 'none'", "frame-src 'none'", "worker-src 'none'", "media-src 'none'"
  ].joined(separator: "; ")
  static let wrapperPolicy = """
    default-src 'none'; base-uri 'none'; form-action 'none'; frame-src baalda-view:; style-src 'unsafe-inline'
    """
  let wrapper: URL
  let probe: URL
  let page: URL
  let sdk: URL
  private let prefix: String

  init?(path: String) {
    let host = UUID().uuidString.lowercased()
    let base = "\(Self.scheme)://\(host)/__baalda"
    let prefix = "/__baalda/vault/\(UUID().uuidString.lowercased())/"
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
    let parts = path.components(separatedBy: "/")
    guard path.utf8.count <= 4096, parts.allSatisfy(Self.valid),
          let wrapper = URL(string: base + "/host"),
          let probe = URL(string: base + "/check"),
          let sdk = URL(string: base + "/sdk.js") else { return nil }
    let encoded = parts.compactMap { $0.addingPercentEncoding(withAllowedCharacters: allowed) }
    guard encoded.count == parts.count, let page = URL(string:
      "\(Self.scheme)://\(host)" + prefix + encoded.joined(separator: "/")) else { return nil }
    self.prefix = prefix
    self.wrapper = wrapper
    self.probe = probe
    self.page = page
    self.sdk = sdk
  }

  func relativePath(_ url: URL) -> String? {
    guard url.absoluteString.utf8.count <= 8192,
          let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
          parts.scheme == Self.scheme, parts.host == wrapper.host,
          parts.user == nil, parts.password == nil, parts.port == nil,
          parts.percentEncodedPath.hasPrefix(prefix) else { return nil }
    let components = parts.percentEncodedPath.dropFirst(prefix.count).components(separatedBy: "/")
    let path = components.compactMap { $0.removingPercentEncoding }
    guard path.count == components.count, path.allSatisfy(Self.valid) else { return nil }
    return path.joined(separator: "/")
  }

  private static func valid(_ part: String) -> Bool {
    !part.isEmpty && !part.hasPrefix(".") &&
      part.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\%").union(.controlCharacters)) == nil
  }

  // This is the only child served until the isolation probe replies to the
  // isolated host. It runs in the exact sandbox used for the real document.
  static let probeHTML = """
    <!doctype html><html><head><script>
      (() => {
        const denied = read => { try { read(); return false } catch { return true } };
        const safe = self.origin === 'null' && self !== parent &&
          !window.webkit?.messageHandlers?.vaultRelay &&
          !window.RTCPeerConnection && !window.webkitRTCPeerConnection &&
          !window.WebSocket && !window.fetch && !window.open &&
          denied(() => parent.document) && denied(() => Function("return true")()) &&
          denied(() => localStorage) && denied(() => sessionStorage);
        parent.postMessage({ channel: 'vault.check', safe }, '*');
      })();
    </script></head></html>
    """

  var wrapperHTML: String {
    """
    <!doctype html><html><head>
      <meta name="viewport" content="width=device-width,initial-scale=1,minimum-scale=1,maximum-scale=8,user-scalable=yes">
      <style>
        html,body { margin:0; width:100%; height:100%; overflow:hidden; background:white }
        iframe { border:0; position:absolute; inset:0; width:100%; height:100%; transform-origin:0 0; }
      </style></head><body>
      <iframe id="page" sandbox="allow-scripts" title="HTML document"
       referrerpolicy="no-referrer" src="\(probe.absoluteString)"></iframe>
    </body></html>
    """
  }
}

struct DashboardResources {
  let host: String
  let guardScript: String
  let sdk: Data

  static let shared: DashboardResources? = {
    guard let url = Bundle.main.url(forResource: "DashboardResources", withExtension: "bundle"),
          let bundle = Bundle(url: url),
          let host = bundle.url(forResource: "host", withExtension: "js"),
          let guardScript = bundle.url(forResource: "viewport", withExtension: "js"),
          let sdk = bundle.url(forResource: "sdk", withExtension: "js") else { return nil }
    return try? DashboardResources(host: String(contentsOf: host, encoding: .utf8),
                                   guardScript: String(contentsOf: guardScript, encoding: .utf8),
                                   sdk: Data(contentsOf: sdk))
  }()
}
