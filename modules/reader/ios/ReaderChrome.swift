import ExpoModulesCore
import SwiftUI
import UIKit

// React insets the reader controls. A full-height native list can instead
// use its own container inset to let rows scroll under the status bar.
class ReaderHostView: ExpoView {
  private var controller: UIHostingController<AnyView>?

  var safeAreaRegions: SafeAreaRegions { [] }
  func content() -> AnyView { AnyView(EmptyView()) }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard window != nil else {
      // A popover that outlives its screen leaves the window black. An enlarged diagram would stay over the next screen.
      if let shown = controller?.presentedViewController, let view = controller?.view,
         shown.popoverPresentationController?.sourceView?.isDescendant(of: view) == true ||
         DiagramScroll.shown?.isDescendant(of: shown.view) == true {
        shown.dismiss(animated: false)
      }
      controller?.willMove(toParent: nil)
      controller?.view.removeFromSuperview()
      controller?.removeFromParent()
      controller = nil
      return
    }
    var next = self.next
    while let target = next, !(target is UIViewController) { next = target.next }
    guard controller == nil, let parent = next as? UIViewController else { return }
    let child = UIHostingController(rootView: content())
    child.safeAreaRegions = safeAreaRegions
    child.view.backgroundColor = .clear
    parent.addChild(child)
    child.view.frame = bounds
    child.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(child.view)
    child.didMove(toParent: parent)
    controller = child
  }
}

@MainActor
private final class HeaderState: ObservableObject {
  @Published var title = ""
  @Published var detail = ""
  @Published var mode = ""
  @Published var info: DocumentInfo?
  @Published var noteAccess = false
  @Published var statusInset: CGFloat = 0
}

final class ReaderHeaderView: ReaderHostView {
  private let state = HeaderState()
  let onHeaderAction = EventDispatcher()

  func updateStatusInset(_ value: Double) { state.statusInset = max(0, value) }

  func updateInfo(_ json: String) { state.info = DocumentInfo(json) }

  func updateNoteAccess(_ allowed: Bool) {
    state.noteAccess = allowed
  }

  func update(title: String, detail: String, mode: String) {
    state.title = title
    state.detail = detail
    state.mode = mode
  }

  override func content() -> AnyView {
    return AnyView(ReaderHeader(state: state) { [weak self] in self?.onHeaderAction(["action": $0]) })
  }
}

private struct ReaderHeader: SwiftUI.View {
  @ObservedObject var state: HeaderState
  let send: (String) -> Void
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

  var body: some SwiftUI.View {
    VaultHeader(title: state.title, subtitle: state.detail,
                noteAccess: state.noteAccess, info: state.info,
                back: state.mode == "document" ? { send("back") } : nil) {
      if state.mode != "empty" {
        VaultHeaderButton(label: "Full screen", symbol: "arrow.up.left.and.arrow.down.right") { send("full") }
        VaultHeaderButton(label: "Document options", symbol: "ellipsis") { send("options") }
      }
    }
    .padding(.top, state.statusInset)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    .background {
      if reduceTransparency { Color(uiColor: .systemBackground) }
    }
  }
}

// Pulling down at the top of the content must not move this outer view into
// its own inset.
private final class FixedScrollView: UIScrollView {
  override var bounds: CGRect {
    get { super.bounds }
    set { super.bounds = CGRect(origin: .zero, size: newValue.size) }
  }
}

// Keep one native scroll edge behind the controls. The actual gestures
// belong to the child list, WebKit, PDFKit or the image zoom view.
final class ReaderViewportView: ExpoView {
  private let viewport = FixedScrollView()
  private weak var content: UIView?
  private weak var header: ReaderHeaderView?
  private var edge: UIInteraction?
  var inset: CGFloat = 0 { didSet { setNeedsLayout() } }

  override func mountChildComponentView(_ child: UIView, index: Int) {
    if let bar = child as? ReaderHeaderView {
      header = bar
      addSubview(bar)
      let effect = UIScrollEdgeElementContainerInteraction()
      effect.edge = .top
      effect.scrollView = viewport
      bar.addInteraction(effect)
      edge = effect
    } else {
      content = child
      viewport.contentInsetAdjustmentBehavior = .never
      viewport.panGestureRecognizer.isEnabled = false
      viewport.scrollsToTop = false
      viewport.showsVerticalScrollIndicator = false
      viewport.topEdgeEffect.style = .soft
      insertSubview(viewport, at: 0)
      // The content fills the screen and reserves the bar heights itself.
      viewport.addSubview(child)
    }
    setNeedsLayout()
  }

  override func unmountChildComponentView(_ child: UIView, index: Int) {
    if child === header {
      if let edge { child.removeInteraction(edge) }
      header = nil
      edge = nil
    } else if child === content {
      content = nil
    }
    child.removeFromSuperview()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    viewport.frame = bounds
    viewport.contentSize = bounds.size
    viewport.contentInset = UIEdgeInsets(top: inset, left: 0, bottom: 0, right: 0)
    viewport.contentOffset = .zero
  }
}
