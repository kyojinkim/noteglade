// From mobile on macOS: swiftc modules/dashboard-view/ios/{DashboardPolicy,DashboardPosition,DashboardChannel,DashboardSchemeHandler}.swift tests/surface-native.swift -o /tmp/surface-test && /tmp/surface-test
import AppKit
import WebKit

// Runs the app's policy, content worlds, URL scheme and SDK in a real offscreen
// WKWebView. The only document and assets are synthetic, in-memory fixtures.
@main @MainActor
private final class SurfaceCheck {
  let policy = DashboardPolicy(path: "Zürich/Demo page.html")!
  var channel: DashboardChannel!
  var browser: WKWebView!
  var received = Set<String>()
  let html = """
    <!doctype html>
    <script src="/__baalda/sdk.js"></script>
    <script src="local.js"></script>
    <script src="data:text/javascript,window.stray%3Dtrue"></script>
    <link rel="stylesheet" href="../colors.css">
    <img src=".hidden.png"><img src="Secret.md"><img src="missing.png">
    <button id="tap" onclick="this.textContent='Done'">Press</button>
    <script>window.noBrowserOpen = !window.open;</script>
    <script>
      function open(note) { return note.id; }
      window.definedOpen = open({ id: 'note-id' }) === 'note-id';
    </script>
    <script>
      addEventListener('load', async () => {
        const info = await baalda.ready;
        const read = await baalda.notes.read('Example.md');
        const button = document.querySelector('#tap');
        button.click();
        const denied = f => { try { f(); return false } catch { return true } };
        await baalda.state.set('checks', {
          sdk: info.name === 'Fixture' && read === 'Approved',
          script: window.localScript === true,
          csp: !window.stray && denied(() => Function("return true")()),
          styles: getComputedStyle(document.body).color === 'rgb(12, 34, 56)',
          action: button.textContent === 'Done',
          storage: denied(() => localStorage) && denied(() => sessionStorage),
          sandbox: origin === 'null' && denied(() => parent.document),
          native: !window.webkit?.messageHandlers?.vaultRelay,
          network: !window.WebSocket && !window.RTCPeerConnection && !window.fetch && window.noBrowserOpen,
          localOpen: window.definedOpen === true,
        });
      });
    </script>
    """

  static func main() {
    _ = NSApplication.shared
    let test = SurfaceCheck()
    test.checkPaths()
    WKContentRuleListStore.default().compileContentRuleList(
      forIdentifier: "BaaldaVaultTest", encodedContentRuleList: DashboardPolicy.rules
    ) { list, _ in
      guard let list else { fatalError("The content blocker did not compile") }
      test.start(list)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 12) { fatalError("WebKit did not finish the checks") }
    RunLoop.main.run()
  }

  func checkPaths() {
    precondition(policy.relativePath(policy.page) == "Zürich/Demo page.html")
    precondition(DashboardPolicy(path: "Other.html")!.relativePath(policy.page) == nil)
    precondition(policy.relativePath(policy.sdk) == nil)
    for path in ["../.hidden/key.png", "../../../outside.css", "a%2fb.css", "a%5cb.css", "%252e%252e/x.css"] {
      let url = URL(string: path, relativeTo: policy.page)!.absoluteURL
      precondition(policy.relativePath(url) == nil, "Incorrectly accepted \(path)")
    }
  }

  func start(_ rules: WKContentRuleList) {
    let directory = "modules/dashboard-view/resources/"
    let resources = DashboardResources(
      host: try! String(contentsOfFile: directory + "host.js", encoding: .utf8),
      guardScript: try! String(contentsOfFile: directory + "viewport.js", encoding: .utf8),
      sdk: try! Data(contentsOf: URL(filePath: directory + "sdk.js")))
    let handler = DashboardSchemeHandler(policy: policy, html: html, sdk: resources.sdk,
      request: { id, path in self.asset(id, path) }, cancel: { _ in })
    channel = DashboardChannel(policy: policy, handler: handler,
      send: { id, request in self.command(id, request) },
      fail: { fatalError("Unexpected WebKit navigation failure") },
      ended: { fatalError("Unexpected web process exit") })
    browser = channel.makeBrowser(bounds: CGRect(x: 0, y: 0, width: 390, height: 844),
                                  resources: resources, fit: true, rules: rules)
    precondition(!browser.configuration.websiteDataStore.isPersistent)
    browser.load(URLRequest(url: policy.wrapper))
  }

  func asset(_ id: String, _ path: String) {
    received.insert(path)
    let resource: (String, String)
    switch path {
    case "Zürich/local.js": resource = ("text/javascript", "window.localScript = true;")
    case "colors.css": resource = ("text/css", "body {color: rgb(12, 34, 56)}")
    case "Zürich/missing.png": resource = ("", "")
    default: fatalError("An unapproved resource reached the host")
    }
    channel.handler.supply(id, mime: resource.0, encoded: Data(resource.1.utf8).base64EncodedString())
  }

  func command(_ id: String, _ request: String) {
    let data = try! JSONSerialization.jsonObject(with: Data(request.utf8)) as! [String: Any]
    switch data["method"] as? String {
    case "vault.info": channel.finish(id, json: #"{"result":{"name":"Fixture","theme":"light"}}"#)
    case "notes.read":
      precondition(data["params"] as? String == "Example.md")
      channel.finish(id, json: #"{"result":"Approved"}"#)
    case "state.get": channel.finish(id, json: #"{"result":null}"#)
    case "state.set":
      let params = data["params"] as! [String: Any]
      let checks = params["value"] as! [String: Bool]
      precondition(checks.count == 10 && checks.values.allSatisfy { $0 }, "Failed \(checks)")
      precondition(received == ["Zürich/local.js", "colors.css", "Zürich/missing.png"])
      channel.finish(id, json: #"{"result":null}"#)
      channel.invalidate()
      browser.stopLoading()
      print("WebKit passed \(checks.count) checks with local assets and isolated SDK")
      exit(0)
    default: fatalError("Unexpected method")
    }
  }
}
