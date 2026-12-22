import SwiftUI

// The active scroller in the Home pane can be a Markdown scroll view, an
// HTML frame, or a scrollable element inside it. Tell UIKit which one the
// user actually touched without installing a competing pan gesture.
private final class HomePane: UIView {
  private weak var tracked: UIScrollView?
  private weak var owner: UIViewController?

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    let hit = super.hitTest(point, with: event)
    guard event?.type == .touches, let hit else { return hit }
    var candidate: UIView? = hit
    while let view = candidate, view !== self {
      if let scroll = view as? UIScrollView, scroll.isScrollEnabled,
         scroll.contentSize.height > scroll.bounds.height + 1 {
        if tracked !== scroll {
          var responder = next
          while let current = responder {
            if let vc = current as? UIViewController, let tab = vc.tabBarController?.selectedViewController,
               isDescendant(of: tab.view) {
              tab.setContentScrollView(scroll, for: .bottom)
              owner = tab
              tracked = scroll
              break
            }
            responder = current.next
          }
        }
        break
      }
      candidate = view.superview
    }
    return hit
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      owner?.setContentScrollView(nil, for: .bottom)
      owner = nil
      tracked = nil
    }
  }
}

struct ReactPane: UIViewRepresentable {
  let content: UIView
  let home: Bool

  func makeUIView(context: Context) -> UIView { home ? HomePane() : UIView() }

  func updateUIView(_ container: UIView, context: Context) {
    guard content.superview !== container else { return }
    container.subviews.forEach { $0.removeFromSuperview() }
    content.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    content.frame = container.bounds
    container.addSubview(content)
  }
}
