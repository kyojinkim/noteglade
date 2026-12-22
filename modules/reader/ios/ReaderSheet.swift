import ExpoModulesCore
import SwiftUI
import UIKit

// Display values only. TypeScript keeps the session, files and permissions and
// resolves every reply against its current state.
enum SheetPage: Decodable {
  case choices(ChoicesPage), storage(StoragePage), pages(PagesPage)

  private enum Key: CodingKey { case kind }

  init(from decoder: Decoder) throws {
    let kind = try decoder.container(keyedBy: Key.self).decode(String.self, forKey: .kind)
    switch kind {
    case "choices": self = .choices(try ChoicesPage(from: decoder))
    case "storage": self = .storage(try StoragePage(from: decoder))
    case "pages": self = .pages(try PagesPage(from: decoder))
    default:
      throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Unknown sheet"))
    }
  }
}

struct ChoicesPage: Decodable {
  struct Choice: Decodable {
    let label: String
    let icon: String?
    let selected: Bool?
    let fontSize: Double?
    // Text that this row puts on the clipboard.
    let copy: String?
  }
  let title: String
  let info: DocumentInfo?
  let choices: [Choice]
}

struct StoragePage: Decodable {
  struct Part: Decodable { let name, size: String; let bytes: Double }
  let title, amount, count: String
  let parts: [Part]
}

struct PagesPage: Decodable { let count, current: Int }

@MainActor
private final class SheetState: ObservableObject {
  @Published var page: SheetPage?
}

struct SheetActions {
  // Reply once the sheet is gone, so the next screen or alert can present.
  let leave: (String, String) -> Void
  let fit: (CGFloat) -> Void
}

// React mounts this zero-size anchor. UIKit owns the presentation so that an
// unmount, such as the app entering the background, always removes the sheet.
final class ReaderSheetView: ExpoView, UISheetPresentationControllerDelegate {
  let onScreenAction = EventDispatcher()
  private let state = SheetState()
  private var sheet: UIViewController?
  private var finished = false
  private var height: CGFloat?

  func update(_ json: String) {
    guard let page = try? JSONDecoder().decode(SheetPage.self, from: Data(json.utf8)) else { return }
    state.page = page
    present()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      sheet?.presentingViewController?.dismiss(animated: false)
      sheet = nil
    } else {
      // Let React finish mounting the tree before looking for a presenter.
      DispatchQueue.main.async { [weak self] in self?.present() }
    }
  }

  private func present(attempt: Int = 0) {
    guard window != nil, sheet == nil, !finished, state.page != nil else { return }
    var responder: UIResponder? = superview
    while let current = responder, !(current is UIViewController) { responder = current.next }
    guard var presenter = responder as? UIViewController else { return }
    while let top = presenter.presentedViewController {
      // Wait for a previous sheet to leave instead of presenting on top of it.
      if top.isBeingDismissed {
        guard attempt < 20 else { finish("close", ""); return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.present(attempt: attempt + 1) }
        return
      }
      presenter = top
    }
    let actions = SheetActions(
      leave: { [weak self] action, value in self?.leave(action, value) },
      fit: { [weak self] height in self?.fit(height) })
    let child = UIHostingController(rootView: SheetContent(state: state, actions: actions))
    child.modalPresentationStyle = .pageSheet
    if let presentation = child.sheetPresentationController {
      presentation.prefersGrabberVisible = true
      presentation.detents = detents
      presentation.delegate = self
    }
    sheet = child
    presenter.present(child, animated: true)
  }

  // A short list gets a sheet of its own height. A long one starts at half height and scrolls.
  private var detents: [UISheetPresentationController.Detent] {
    [.custom { [weak self] context in
      let half = context.maximumDetentValue / 2
      guard let height = self?.height, height < half * 1.5 else { return half }
      return height
    }, .large()]
  }

  private func fit(_ height: CGFloat) {
    guard self.height != height else { return }
    self.height = height
    sheet?.sheetPresentationController?.invalidateDetents()
  }

  private func finish(_ action: String, _ value: String) {
    guard !finished else { return }
    finished = true
    sheet = nil
    onScreenAction(["action": action, "value": value])
  }

  private func leave(_ action: String, _ value: String) {
    guard !finished, let sheet, !sheet.isBeingDismissed else { return }
    sheet.presentingViewController?.dismiss(animated: true) { [weak self] in
      // An unmount during the animation already withdrew this choice.
      guard let self, self.window != nil else { return }
      self.finish(action, value)
    }
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    finish("close", "")
  }
}

private struct SheetContent: SwiftUI.View {
  @ObservedObject var state: SheetState
  let actions: SheetActions

  var body: some SwiftUI.View {
    switch state.page {
    case .choices(let page): ChoicesSheet(page: page, actions: actions)
    case .storage(let page): StorageSheet(page: page, actions: actions)
    case .pages(let page): PagesSheet(page: page, actions: actions)
    case nil: EmptyView()
    }
  }
}
