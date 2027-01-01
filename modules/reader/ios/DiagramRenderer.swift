import CoreGraphics
import Observation
import WebKit

struct Diagram {
  let page: CGPDFPage
  let size: CGSize
  // What the author calls the diagram, for VoiceOver.
  let title: String?
}

// What was drawn for one place in a note, which can get another text or appearance while a diagram is drawn.
@MainActor @Observable
final class DiagramPlace<Outcome> {
  struct Wanted: Hashable {
    let source: String, dark: Bool
    var other: Wanted { .init(source: source, dark: !dark) }
  }
  private var outcomes: [Wanted: Outcome] = [:]
  @ObservationIgnored private var source: String?

  subscript(wanted: Wanted) -> Outcome? { outcomes[wanted] }

  // A drawing that ends late belongs to the text that it was started for, so it never takes the place of another one.
  func fill(_ wanted: Wanted, draw: (Wanted) async -> Outcome?) async {
    if source != wanted.source { outcomes = [:] }
    source = wanted.source
    guard let outcome = await draw(wanted), source == wanted.source else { return }
    outcomes[wanted] = outcome
  }
}

enum DiagramFailure: Error { case unavailable, invalid, slow }

// Mermaid needs a browser to measure text. One hidden web view draws every diagram,
// and the note shows the result as a picture, so no web content is on the screen.
@MainActor
final class DiagramRenderer: NSObject, WKNavigationDelegate {
  // Scripts of the page itself never run: only Mermaid does, in a world of its own.
  // Its styles are inline, and nothing can be loaded.
  static let html = """
    <!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
    <style>html,body{margin:0;background:transparent;font-family:-apple-system,sans-serif}</style></head><body></body></html>
    """
  static let rules = """
    [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
     {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},
     {"trigger":{"url-filter":"^about:"},"action":{"type":"ignore-previous-rules"}}]
    """
  // Some charts are as wide as the page they are on.
  private static let frame = CGRect(x: 0, y: 0, width: 640, height: 800)
  // The settings of Baalda. A diagram cannot change those that are listed as secure.
  private static let draw = """
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
      flowchart: { htmlLabels: false }, theme: dark ? 'dark' : 'default',
      // In Mermaid the line shows through its label, so the text looks struck out. The light color is see-through too.
      themeVariables: { fontFamily: '-apple-system, sans-serif', ...(dark ? {} : { edgeLabelBackground: '#e8e8e8' }) },
      themeCSS: '.edgeLabel rect { opacity: 1 !important; }',
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering',
        'themeCSS', 'themeVariables', 'theme', 'htmlLabels', 'fontFamily'],
    });
    document.body.replaceChildren();
    const { svg } = await mermaid.render('diagram', source);
    document.body.innerHTML = svg;
    const drawing = document.body.querySelector('svg');
    const box = drawing.viewBox.baseVal;
    const width = box?.width || drawing.getBoundingClientRect().width;
    const height = box?.height || drawing.getBoundingClientRect().height;
    drawing.style.cssText += ';display:block;max-width:none';
    drawing.setAttribute('width', width);
    drawing.setAttribute('height', height);
    return { width, height, title: drawing.querySelector(':scope > title')?.textContent ?? '' };
    """

  private let library: () -> String?
  private let limit: Duration
  private let world = WKContentWorld.world(name: "diagram")
  private var browser: WKWebView?
  private var opened: ((Result<Void, Error>) -> Void)?
  private var last: Task<Diagram, Error>?
  private var idle: Task<Void, Never>?

  init(limit: Duration = .seconds(10), library: @escaping () -> String?) {
    self.limit = limit
    self.library = library
  }

  // One at a time, because they share one page.
  func draw(_ source: String, dark: Bool) async throws -> Diagram {
    let before = last
    let task = Task {
      _ = try? await before?.value
      try Task.checkCancellation()
      return try await self.attempt(source, dark: dark)
    }
    last = task
    return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
  }

  private func attempt(_ source: String, dark: Bool) async throws -> Diagram {
    idle?.cancel()
    defer { rest() }
    // A diagram that takes too long takes its web view with it. The next one gets a new view.
    var late = false
    let watch = Task {
      try await Task.sleep(for: limit)
      late = true
      close()
    }
    defer { watch.cancel() }
    do {
      return try await render(source, dark: dark)
    } catch {
      throw late ? DiagramFailure.slow : error
    }
  }

  private func render(_ source: String, dark: Bool) async throws -> Diagram {
    let browser = try await open()
    let result: Any?
    do {
      // The text of the note is an argument, never a part of the script.
      result = try await call(browser, ["source": source, "dark": dark])
    } catch let error as DiagramFailure {
      throw error
    } catch {
      throw DiagramFailure.invalid
    }
    guard let values = result as? [String: Any],
          let width = values["width"] as? Double, let height = values["height"] as? Double,
          width.isFinite, height.isFinite, width >= 1, height >= 1 else { throw DiagramFailure.invalid }
    // A page of a PDF ends at 14400 points.
    guard width <= 14_400, height <= 14_400 else { throw DiagramFailure.invalid }
    let area = CGRect(x: 0, y: 0, width: width.rounded(.up), height: height.rounded(.up))
    let options = WKPDFConfiguration()
    options.rect = area
    options.allowTransparentBackground = true
    let data = try await pdf(browser, options)
    guard let provider = CGDataProvider(data: data as CFData), let document = CGPDFDocument(provider),
          let page = document.page(at: 1) else { throw DiagramFailure.invalid }
    let title = values["title"] as? String
    return Diagram(page: page, size: area.size, title: title?.isEmpty == false ? title : nil)
  }

  // WebKit answers neither of these when its view closes, so closing answers them here.
  private var waiting: [UUID: (Error) -> Void] = [:]

  private func answer<Value>(_ start: (@escaping (Result<Value, Error>) -> Void) -> Void) async throws -> Value {
    let id = UUID()
    return try await withCheckedThrowingContinuation { continuation in
      waiting[id] = { continuation.resume(throwing: $0) }
      start { [weak self] result in
        guard self?.waiting.removeValue(forKey: id) != nil else { return }
        continuation.resume(with: result)
      }
    }
  }

  private func call(_ browser: WKWebView, _ arguments: [String: Any]) async throws -> Any? {
    try await answer { done in
      browser.callAsyncJavaScript(Self.draw, arguments: arguments, in: nil, in: world) { result in
        done(result.map { Optional($0) })
      }
    }
  }

  private func pdf(_ browser: WKWebView, _ options: WKPDFConfiguration) async throws -> Data {
    try await answer { done in browser.createPDF(configuration: options) { done($0) } }
  }

  private func open() async throws -> WKWebView {
    if let browser { return browser }
    guard let script = library(), let store = WKContentRuleListStore.default(),
          let rules = try await store.compileContentRuleList(
            forIdentifier: "DiagramOfflineV1", encodedContentRuleList: Self.rules) else {
      throw DiagramFailure.unavailable
    }
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.defaultWebpagePreferences.allowsContentJavaScript = false
    configuration.userContentController.add(rules)
    configuration.userContentController.addUserScript(
      WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: world))
    let view = WKWebView(frame: Self.frame, configuration: configuration)
    view.navigationDelegate = self
    browser = view
    try await answer { (done: @escaping (Result<Void, Error>) -> Void) in
      opened = done
      view.loadHTMLString(Self.html, baseURL: nil)
    }
    return view
  }

  private func finish(_ result: Result<Void, Error>) {
    let done = opened
    opened = nil
    done?(result)
  }

  private func close() {
    browser?.navigationDelegate = nil
    browser?.stopLoading()
    browser = nil
    opened = nil
    let ends = waiting.values
    waiting = [:]
    for end in ends { end(DiagramFailure.unavailable) }
  }

  // Mermaid takes a lot of memory, so it does not stay after the last diagram.
  private func rest() {
    idle = Task {
      try? await Task.sleep(for: .seconds(20))
      if !Task.isCancelled { close() }
    }
  }

  // Only the page above opens. A link in a diagram leads nowhere.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
    decisionHandler(opened != nil && action.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(.success(())) }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { close() }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { close() }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { close() }
}
