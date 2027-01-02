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
  // These started from the settings of Baalda. A diagram cannot change those that are listed as secure.
  private static let draw = #"""
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', fontFamily: '-apple-system, sans-serif',
      // The colors and curved lines that Mermaid had before version 13. Only the lines of an ER diagram are always straight.
      theme: dark ? 'classic-dark' : 'classic', curve: 'basis',
      // A plan in the colors of the theme hides a milestone in the light, and its days off shine in the dark.
      themeVariables: dark
        ? { taskBkgColor: '#595c5c', taskBorderColor: '#ffffff', activeTaskBkgColor: '#3b6a94', activeTaskBorderColor: '#ffffff',
            excludeBkgColor: '#48484a' }
        : { taskBkgColor: '#656bc9', taskBorderColor: '#534fbc', taskTextColor: 'white', activeTaskBkgColor: '#bfc7ff',
            activeTaskBorderColor: '#534fbc' },
      // Boxes as wide as their text, and a plan as wide as the page. Wider ones would be small on a phone.
      flowchart: { minNodeWidth: 0, wrappingWidth: 200 },
      state: { minNodeWidth: 0, wrappingWidth: 200 }, gantt: { useWidth: 640 },
      // Plain colors, because an older web view does not know the newest CSS.
      output: { cssVariables: false },
      // Mermaid itself protects the other settings that matter.
      secure: ['theme', 'themeVariables', 'fontFamily'],
    });
    // Mermaid shows the tags that it does not draw, and the names of icons, as they are written. Tags around text leave
    // the text, and a block has its own line. A tag or an icon that is all a label has stays, because it is the label.
    const says = text => /[\u0003\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text.replace(/\u0002\d+\u0002|<[^<>]*>/g, ''));
    const words = (label, markdown) => {
      // What is in a link is an address, and what is in a formula is no markup.
      const held = [];
      let text = label.replace(/[\u0001-\u0003]/g, '').replace(/\$\$[^]*?\$\$|<a\s(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi, part => {
        const mark = part[0] === '$' ? '\u0003' : '\u0002';
        return mark + (held.push(part) - 1) + mark;
      }), before;
      for (let depth = 0; depth < 9 && before !== text; depth++) {
        before = text;
        text = text.replace(
          /<(span|small|big|font|code|mark|kbd|tt|var|samp|label|td|th|div|p|center|section|h[1-6]|ul|ol|li|pre|blockquote|table|thead|tbody|tr)(?:\s[^<>]*)?>((?:(?!<\1[\s>])[^])*?)<\/\1>/gi,
          (all, tag, inner) => !/[^\s\u0001]/.test(inner.replace(/<[^<>]*>/g, '')) ? all :
            /^t[dh]$/i.test(tag) ? inner + ' ' : /^(?:span|small|big|font|code|mark|kbd|tt|var|samp|label)$/i.test(tag) ? inner : '\u0001' + inner.trim() + '\u0001');
      }
      // A paragraph or an item of a list needs no end. After a slash or an equals sign it is a name, as in "/users/<p>".
      text = text.replace(/(?<=^|[^\s/=:<>]\s{0,3})<(?:p|li)>(?=[\p{L}\p{N}])/gu, '\u0001');
      const bare = text.replace(/<!--[^<>]*-->|<img(?:[\s/][^<>]*)?>/gi, '').replace(/<hr(?:[\s/][^<>]*)?>/gi, '\u0001');
      text = (says(bare) ? bare : text).replace(/\u0001[\u0001\s]*/g, (run, at, all) => {
        const before = all.slice(0, at), after = all.slice(at + run.length);
        if (!before || !after || /<br\s*\/?>\s*$/i.test(before.slice(-9)) || /^<br[\s/>]/i.test(after)) return '';
        // Bold text ends with its line, so a block inside it stays on the line.
        const line = [before.split(/<br\s*\/?>|\n/i).pop(), after.split(/<br\s*\/?>|\n/i)[0]];
        const bold = markdown && line.every(part => part.split('**').length % 2 === 0);
        return !bold ? '<br>' : before.endsWith('**') || after.startsWith('**') ? '' : ' ';
      });
      const named = text.replace(/(?<![a-z\d_])(\*{0,2})fa[a-z]?:fa-[\w-]+(?![\w-]|\]\()\1(?:[ \t]|<br\s*\/?>)?/gi, '');
      return (says(named) ? named : text).replace(/[\u0002\u0003](\d+)[\u0002\u0003]/g, (mark, at) => held[at]);
    };
    // The labels are cleaned when the diagram is read, because in its source the same text can mean a shape or an arrow.
    // A sequence diagram often names tags, so its text stays as it is written.
    await mermaid.registerPlugins([...(globalThis.plugins ?? []), { kind: 'extension', id: 'labels', label: { box(label, request, { inline, diagram }) {
      // Mermaid asks this for each label right before it reads the label.
      inline.markdown = request.markup === 'markdown';
      if (inline.cleans || diagram === 'sequence') return;
      const { extract } = inline;
      inline.cleans = true;
      inline.extract = (raw, ...rest) => {
        const source = words(raw, inline.markdown);
        return extract(source, ...rest) ?? (source === raw ? undefined : { source, boxes: [] });
      };
    } } }]);
    document.body.replaceChildren();
    const { svg } = await mermaid.render('diagram', source.replace(/^[ \t]*::icon\([^()\n]*\)[ \t]*$/gm, ''));
    document.body.innerHTML = svg;
    const drawing = document.body.querySelector('svg');
    const box = drawing.viewBox.baseVal;
    const width = box?.width || drawing.getBoundingClientRect().width;
    const height = box?.height || drawing.getBoundingClientRect().height;
    drawing.style.cssText += ';display:block;max-width:none';
    drawing.setAttribute('width', width);
    drawing.setAttribute('height', height);
    return { width, height, title: drawing.querySelector(':scope > title')?.textContent ?? '' };
    """#

  private let library: () -> String?
  private let plugins: () -> String?
  private let limit: Duration
  private let world = WKContentWorld.world(name: "diagram")
  private var browser: WKWebView?
  private var closings = 0
  private var opened: ((Result<Void, Error>) -> Void)?
  private var last: Task<Diagram, Error>?
  private var idle: Task<Void, Never>?
  // The page that has the plugins.
  private weak var extended: WKWebView?

  init(limit: Duration = .seconds(10), plugins: @escaping () -> String? = { nil }, library: @escaping () -> String?) {
    self.limit = limit
    self.library = library
    self.plugins = plugins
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
      // Formulas and the hand-drawn look have a file of their own, because few diagrams need it.
      if extended !== browser, source.contains("$$") || source.contains("handDrawn"), let script = plugins() {
        _ = try await call(browser, script, [:])
        extended = browser
      }
      // The text of the note is an argument, never a part of the script.
      result = try await call(browser, Self.draw, ["source": source, "dark": dark])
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

  private func call(_ browser: WKWebView, _ script: String, _ arguments: [String: Any]) async throws -> Any? {
    // A view that closed in the meantime has no limit any more.
    guard browser === self.browser else { throw DiagramFailure.unavailable }
    return try await answer { done in
      browser.callAsyncJavaScript(script, arguments: arguments, in: nil, in: world) { result in
        done(result.map { Optional($0) })
      }
    }
  }

  private func pdf(_ browser: WKWebView, _ options: WKPDFConfiguration) async throws -> Data {
    try await answer { done in browser.createPDF(configuration: options) { done($0) } }
  }

  private func open() async throws -> WKWebView {
    if let browser { return browser }
    let before = closings
    guard let script = library(), let store = WKContentRuleListStore.default(),
          let rules = try await store.compileContentRuleList(
            forIdentifier: "DiagramOfflineV1", encodedContentRuleList: Self.rules) else {
      throw DiagramFailure.unavailable
    }
    // Without this, a page that opens after its time is over would have no limit.
    guard closings == before else { throw DiagramFailure.unavailable }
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
    closings += 1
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
