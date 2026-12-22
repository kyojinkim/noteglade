import WebKit

@MainActor
final class DashboardChannel: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
  private typealias Reply = (Any?, String?) -> Void
  static let name = "vaultRelay"
  let world = WKContentWorld.world(name: UUID().uuidString)
  private let capability = UUID().uuidString
  private let policy: DashboardPolicy
  let handler: DashboardSchemeHandler
  private enum Stage { case wrapper, probe, verifying, document, loaded }
  private var stage = Stage.wrapper
  var loaded: Bool { stage == .loaded }
  private let fail: () -> Void
  private let ended: () -> Void
  private let moved: (Double) -> Void
  private let send: (String, String) -> Void
  private var waiting = [String: Reply]()
  private var active = true
  private weak var browser: WKWebView?

  init(policy: DashboardPolicy, handler: DashboardSchemeHandler, send: @escaping (String, String) -> Void,
       fail: @escaping () -> Void, ended: @escaping () -> Void,
       moved: @escaping (Double) -> Void = { _ in }) {
    self.policy = policy
    self.handler = handler
    self.send = send
    self.fail = fail
    self.ended = ended
    self.moved = moved
  }

  func makeBrowser(bounds: CGRect, resources: DashboardResources, fit: Bool, top: Double = 0, bottom: Double = 0,
                   start: Double = 0, rules: WKContentRuleList) -> WKWebView {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    #if os(iOS)
    configuration.dataDetectorTypes = []
    #endif
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    configuration.mediaTypesRequiringUserActionForPlayback = .all
    configuration.userContentController.add(rules)
    configuration.setURLSchemeHandler(handler, forURLScheme: DashboardPolicy.scheme)
    install(resources, fit: fit, top: top, bottom: bottom, in: configuration.userContentController)
    DashboardPosition.install(start, world: world, in: configuration.userContentController) { [weak self] y in
      guard let self, self.active, self.loaded else { return }
      self.moved(y)
    }

    let browser = WKWebView(frame: bounds, configuration: configuration)
    self.browser = browser
    browser.allowsLinkPreview = false
    browser.allowsBackForwardNavigationGestures = false
    #if os(iOS)
    browser.scrollView.contentInsetAdjustmentBehavior = .never
    #endif
    browser.navigationDelegate = self
    browser.uiDelegate = self
    return browser
  }

  private func install(_ resources: DashboardResources, fit: Bool, top: Double, bottom: Double,
                       in controller: WKUserContentController) {
    controller.addScriptMessageHandler(self, contentWorld: world, name: Self.name)
    controller.addUserScript(WKUserScript(source: resources.guardScript + "(\(top), \(bottom));",
                                          injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page))
    let relay = resources.host + "('\(capability)', \(fit), \(top), \(bottom));"
    controller.addUserScript(WKUserScript(source: relay,
                                          injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                             replyHandler: @escaping (Any?, String?) -> Void) {
    guard active, let browser, message.webView === browser, message.frameInfo.isMainFrame,
          message.world.name == world.name, message.name == Self.name,
          let packet = message.body as? [String: Any], packet["capability"] as? String == capability else {
      replyHandler(nil, "Invalid sender")
      return
    }
    if packet["check"] as? Bool == true, stage == .verifying {
      stage = .document
      handler.verified = true
      replyHandler(policy.page.absoluteString, nil)
      return
    }
    guard loaded, let raw = packet["request"] as? String, raw.utf8.count <= 65536, waiting.count < 36,
          let body = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
          body["channel"] as? String == "baalda.dashboard.v1",
          let method = body["method"] as? String, DashboardPolicy.methods.contains(method) else {
      replyHandler(nil, "Invalid message")
      return
    }
    let id = UUID().uuidString
    waiting[id] = replyHandler
    send(id, raw)
    // The bridge starts the 14-second work budget after the note consent sheet.
    // Its five-minute decision limit must also fit inside this WebKit watchdog.
    let needsConsent = method.hasPrefix("notes.") || method == "graph.edges" || method == "app.open"
    DispatchQueue.main.asyncAfter(deadline: .now() + (needsConsent ? 314 : 14)) { [weak self] in
      self?.waiting.removeValue(forKey: id)?(nil, "Dashboard timeout")
    }
  }

  private func navigate(method: String, key: String, value: String) {
    guard active, value.utf8.count <= 4096, waiting.count < 36,
          let packet = try? JSONSerialization.data(withJSONObject: [
            "method": method, "params": [key: value]
          ]) else { return }
    // Native link taps do not need a reply in the page.
    send(UUID().uuidString, String(decoding: packet, as: UTF8.self))
  }

  func finish(_ id: String, json: String) {
    guard active, let reply = waiting.removeValue(forKey: id) else { return }
    if json.utf8.count > 10 * 1024 * 1024 + 64 { reply(nil, "Oversized reply") } else { reply(json, nil) }
  }

  // Permit exactly three loads. The probe and the document use
  // the same sandboxed child. No other document may inherit pending replies.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard webView === browser, let url = action.request.url,
          let target = action.targetFrame, !action.shouldPerformDownload else {
      decisionHandler(.cancel)
      return
    }
    switch stage {
    case .wrapper where target.isMainFrame && url == policy.wrapper:
      stage = .probe
    case .probe where !target.isMainFrame && url == policy.probe:
      stage = .verifying
    case .document where !target.isMainFrame && url == policy.page:
      stage = .loaded
    default:
      decisionHandler(.cancel)
      guard stage == .loaded, action.navigationType == .linkActivated,
            !action.sourceFrame.isMainFrame else { return }
      if let path = policy.relativePath(url),
         ["md", "markdown", "mdx", "txt", "html", "htm"].contains(url.pathExtension.lowercased()) {
        navigate(method: "app.open", key: "path", value: path)
      } else if ["https", "mailto"].contains(url.scheme?.lowercased()) {
        navigate(method: "app.openExternal", key: "url", value: url.absoluteString)
      }
      return
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
               initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
               decisionHandler: @escaping (WKPermissionDecision) -> Void) {
    decisionHandler(.deny)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if webView === browser { ended() }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if webView === browser, (error as? URLError)?.code != .cancelled { fail() }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
               withError error: Error) {
    if webView === browser, (error as? URLError)?.code != .cancelled { fail() }
  }

  func invalidate() {
    active = false
    browser = nil
    handler.invalidate()
    let replies = waiting
    waiting.removeAll()
    for reply in replies.values { reply(nil, "Document closed") }
  }
}
