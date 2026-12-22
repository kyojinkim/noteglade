import CryptoKit
import ExpoModulesCore
import WebKit

public final class DashboardViewModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DashboardView")
    Constant("runtimeDigest") {
      guard let resources = DashboardResources.shared else { return "" }
      var hash = SHA256()
      for script in [resources.sdk, Data(resources.host.utf8), Data(resources.guardScript.utf8)] {
        hash.update(data: Data(SHA256.hash(data: script)))
      }
      return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }
    View(DashboardView.self) {
      Events("onCommand", "onResource", "onCancel", "onFailure", "onPosition")
      Prop("html") { (view: DashboardView, html: String) in view.html = html }
      Prop("path") { (view: DashboardView, path: String) in view.path = path }
      Prop("fit") { (view: DashboardView, fit: Bool) in view.fit = fit }
      Prop("topInset") { (view: DashboardView, value: Double) in view.top = max(0, value) }
      Prop("bottomInset") { (view: DashboardView, value: Double) in view.bottom = max(0, value) }
      Prop("startAt") { (view: DashboardView, value: Double?) in view.start = value ?? 0 }
      OnViewDidUpdateProps { (view: DashboardView) in view.update() }
      AsyncFunction("reply") { (view: DashboardView, id: String, json: String) in
        MainActor.assumeIsolated { view.channel?.finish(id, json: json) }
      }
      AsyncFunction("supply") { (view: DashboardView, id: String, mime: String, body: String) in
        MainActor.assumeIsolated { view.channel?.handler.supply(id, mime: mime, encoded: body) }
      }
    }
  }
}

final class DashboardView: ExpoView {
  let onCommand = EventDispatcher()
  let onResource = EventDispatcher()
  let onCancel = EventDispatcher()
  let onFailure = EventDispatcher()
  let onPosition = EventDispatcher()
  var html: String? { didSet { if oldValue != html { dirty = true } } }
  var path: String? { didSet { if oldValue != path { dirty = true } } }
  var fit = true
  var top = 0.0
  var bottom = 0.0
  var start = 0.0
  private(set) var channel: DashboardChannel?
  private var browser: WKWebView?
  private var policy: DashboardPolicy?
  private var dirty = true
  private var opened = Date.distantPast
  private var fitted = true
  private var reserved = (0.0, 0.0)

  override func layoutSubviews() {
    super.layoutSubviews()
    browser?.frame = bounds
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      dispose()
      dirty = true
    } else {
      update()
    }
  }

  func update() {
    guard window != nil, let html, let path else { return }
    if !dirty {
      guard let browser, let channel else { return }
      if reserved != (top, bottom) {
        reserved = (top, bottom)
        browser.callAsyncJavaScript("window.setVaultInsets(top, bottom)", arguments: ["top": top, "bottom": bottom],
                                    in: nil, in: channel.world, completionHandler: nil)
      }
      guard fitted != fit else { return }
      fitted = fit
      browser.scrollView.setZoomScale(1, animated: false)
      browser.callAsyncJavaScript("window.setVaultFit(fit)", arguments: ["fit": fit],
                                  in: nil, in: channel.world, completionHandler: nil)
      return
    }
    dispose()
    dirty = false
    guard let policy = DashboardPolicy(path: path), let resources = DashboardResources.shared else {
      fail()
      return
    }
    self.policy = policy
    // No web content, even the trusted wrapper, is loaded before the content
    // blocker compiles. Never fall back to an unrestricted web view.
    WKContentRuleListStore.default().compileContentRuleList(
      forIdentifier: "BaaldaVaultLocalOnlyV1", encodedContentRuleList: DashboardPolicy.rules
    ) { [weak self] rules, _ in
      guard let self, self.policy?.wrapper == policy.wrapper else { return }
      guard let rules else { self.fail(); return }
      self.mount(policy, html: html, resources: resources, rules: rules)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
      guard let self, self.policy?.wrapper == policy.wrapper, self.channel?.loaded != true else { return }
      self.fail()
    }
  }

  private func mount(_ policy: DashboardPolicy, html: String, resources: DashboardResources,
                     rules: WKContentRuleList) {
    let handler = DashboardSchemeHandler(policy: policy, html: html, sdk: resources.sdk,
      request: { [weak self] id, path in self?.onResource(["id": id, "path": path]) },
      cancel: { [weak self] id in self?.onCancel(["id": id]) })
    let channel = DashboardChannel(policy: policy, handler: handler,
      send: { [weak self] id, request in self?.onCommand(["id": id, "request": request]) },
      fail: { [weak self] in self?.fail() }, ended: { [weak self] in self?.restart() },
      moved: { [weak self] y in self?.onPosition(["y": y]) })
    self.channel = channel
    opened = Date()
    fitted = fit
    reserved = (top, bottom)
    let browser = channel.makeBrowser(bounds: bounds, resources: resources, fit: fit,
                                      top: top, bottom: bottom, start: start, rules: rules)
    self.browser = browser
    let doubleTap = UITapGestureRecognizer(target: self, action: #selector(toggleZoom(_:)))
    doubleTap.numberOfTapsRequired = 2
    doubleTap.cancelsTouchesInView = false
    browser.addGestureRecognizer(doubleTap)
    addSubview(browser)
    browser.load(URLRequest(url: policy.wrapper))
  }

  @objc private func toggleZoom(_ gesture: UITapGestureRecognizer) {
    guard let scroll = browser?.scrollView, let content = scroll.delegate?.viewForZooming?(in: scroll) else { return }
    if scroll.zoomScale > scroll.minimumZoomScale + 0.01 {
      scroll.setZoomScale(scroll.minimumZoomScale, animated: true)
      return
    }
    let point = gesture.location(in: content)
    let scale = min(scroll.maximumZoomScale, scroll.minimumZoomScale * 2)
    let size = CGSize(width: scroll.bounds.width / scale, height: scroll.bounds.height / scale)
    scroll.zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2,
                           width: size.width, height: size.height), animated: true)
  }

  // iOS may reclaim the page's process while another app is in front. Load the
  // same document again, unless the page itself keeps failing.
  private func restart() {
    guard channel?.loaded == true, Date().timeIntervalSince(opened) > 10 else { return fail() }
    dirty = true
    update()
  }

  private func fail() {
    dispose()
    onFailure(["message": "The interactive preview couldn’t open safely."])
  }

  private func dispose() {
    policy = nil
    channel?.invalidate()
    channel = nil
    browser?.navigationDelegate = nil
    browser?.uiDelegate = nil
    browser?.configuration.userContentController.removeAllScriptMessageHandlers()
    browser?.configuration.userContentController.removeAllUserScripts()
    browser?.stopLoading()
    browser?.removeFromSuperview()
    browser = nil
  }
}
