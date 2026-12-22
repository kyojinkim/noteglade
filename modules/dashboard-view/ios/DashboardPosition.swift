import WebKit

// Reports how far the page has scrolled and starts it there again. The script
// runs in the app's own content world, which the page can neither see nor call.
@MainActor
final class DashboardPosition: NSObject, WKScriptMessageHandler {
  private static let name = "vaultPosition"
  private let report: (Double) -> Void

  private init(report: @escaping (Double) -> Void) { self.report = report }

  static func install(_ start: Double, world: WKContentWorld, in controller: WKUserContentController,
                      report: @escaping (Double) -> Void) {
    controller.add(DashboardPosition(report: report), contentWorld: world, name: name)
    let offset = start.isFinite ? max(0, start) : 0
    controller.addUserScript(WKUserScript(source: script + "(\(offset));", injectionTime: .atDocumentStart,
                                          forMainFrameOnly: false, in: world))
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard !message.frameInfo.isMainFrame, let y = message.body as? Double, y.isFinite else { return }
    report(max(0, y))
  }

  // A dashboard can grow while it loads its notes. Wait until it is long enough,
  // and stop as soon as the reader touches the page.
  private static let script = """
  (function follow(start) {
    'use strict';
    if (window === window.top) return;
    let timer, waiting = start > 0;
    const stop = () => { waiting = false; };
    const place = () => {
      const root = document.documentElement;
      if (!waiting || !root || root.scrollHeight - innerHeight < start) return;
      stop();
      window.scrollTo({ top: start, behavior: 'instant' });
    };
    window.addEventListener('scroll', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!waiting) window.webkit.messageHandlers.vaultPosition.postMessage(window.scrollY);
      }, 250);
    }, { passive: true });
    if (!waiting) return;
    window.addEventListener('touchstart', stop, { once: true, passive: true });
    setTimeout(stop, 15000);
    window.addEventListener('DOMContentLoaded', () => {
      const observer = new ResizeObserver(place);
      observer.observe(document.documentElement);
      if (document.body) observer.observe(document.body);
      place();
    }, { once: true });
    window.addEventListener('load', place, { once: true });
  })
  """
}
