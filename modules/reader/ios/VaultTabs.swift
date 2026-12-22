import ExpoModulesCore
import SwiftUI
import UIKit

enum VaultTab: String {
  case home, browse, gallery, settings, search
}

typealias VaultAction = (String, String) -> Void

@MainActor
private final class VaultState: ObservableObject {
  // Keep the native pull indicator alive until the matching JS request settles.
  private var pending: (id: String, completion: AsyncStream<Void>.Continuation)?

  func refresh(_ request: (String) -> Void) async {
    guard pending == nil else { return }
    let id = UUID().uuidString
    let (stream, completion) = AsyncStream<Void>.makeStream()
    pending = (id, completion)
    defer { finishRefresh(id) }
    request(id)
    for await _ in stream {}
  }

  func finishRefresh(_ id: String? = nil) {
    guard id == nil || pending?.id == id else { return }
    pending?.completion.finish()
    pending = nil
  }

  @Published var selection = VaultTab.home
  @Published var fullScreen = false
  @Published var query = ""
  var searchActive = false
  @Published var panes: [UIView] = []
  @Published var pages: [VaultTab: VaultPage] = [:]
}

// The React children stay in the same Fabric tree as the reader and its modals.
// Only their UIKit containers are supplied by the corresponding SwiftUI tabs.
final class VaultTabsView: ExpoView {
  let onVaultAction = EventDispatcher()
  private let state = VaultState()
  private var host: UIViewController?

  func select(_ value: String) {
    if let tab = VaultTab(rawValue: value), tab != state.selection { state.selection = tab }
  }

  func finishRefresh(_ id: String) { state.finishRefresh(id) }

  func setFullScreen(_ value: Bool) { state.fullScreen = value }

  func setSearchActive(_ value: Bool) {
    // A full-screen reader removes the hosting controller from its window.
    // Restore the accepted term before UIKit reconnects the search field.
    if value && !state.searchActive {
      state.query = state.pages[.search]?.term ?? ""
    }
    state.searchActive = value
  }

  func update(_ tab: VaultTab, _ json: String) {
    state.pages[tab] = try? JSONDecoder().decode(VaultPage.self, from: Data(json.utf8))
  }

  override func mountChildComponentView(_ child: UIView, index: Int) {
    state.panes.insert(child, at: index)
  }

  override func unmountChildComponentView(_ child: UIView, index: Int) {
    child.removeFromSuperview()
    state.panes.removeAll { $0 === child }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      state.finishRefresh()
      host?.willMove(toParent: nil)
      host?.view.removeFromSuperview()
      host?.removeFromParent()
      host = nil
      return
    }
    var responder: UIResponder? = superview
    while let current = responder, !(current is UIViewController) { responder = current.next }
    guard host == nil,
          let parent = responder as? UIViewController else { return }
    let child = UIHostingController(rootView: VaultTabs(state: state) { [weak self] tab, action, value in
      self?.onVaultAction(["tab": tab.rawValue, "action": action, "value": value])
    })
    parent.addChild(child)
    child.view.frame = bounds
    child.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(child.view)
    child.didMove(toParent: parent)
    host = child
  }
}

private struct VaultTabs: SwiftUI.View {
  @ObservedObject var state: VaultState
  let send: (VaultTab, String, String) -> Void
  private var query: Binding<String> {
    Binding(get: { state.query }, set: { value in
      guard state.searchActive, state.selection == .search, state.query != value else { return }
      state.query = value
      send(.search, "query", value)
    })
  }

  // The selected tab takes its color from the app icon: the navy of its background on a
  // light bar, and the pale blue of its first stroke on a dark bar.
  private static let brand = Color(UIColor { $0.userInterfaceStyle == .dark
    ? UIColor(red: 0.66, green: 0.83, blue: 1, alpha: 1) : UIColor(red: 0.08, green: 0.16, blue: 0.29, alpha: 1) })

  var body: some SwiftUI.View {
    TabView(selection: Binding(get: { state.selection }, set: { tab in
      let reselected = tab == state.selection
      state.selection = tab
      send(tab, reselected ? "reselect" : "select", "")
    })) {
      Tab("Home", systemImage: "house", value: VaultTab.home) {
        pane(0).toolbar(state.fullScreen ? .hidden : .automatic, for: .tabBar)
      }
      Tab("Browse", systemImage: "folder", value: VaultTab.browse) {
        collection(.browse)
      }
      Tab("Gallery", systemImage: "square.grid.2x2", value: VaultTab.gallery) {
        collection(.gallery)
      }
      // iPhone tab bars hold five tabs, so Settings also contains the saved items.
      Tab("Settings", systemImage: "gearshape", value: VaultTab.settings) {
        pane(1)
      }
      Tab(value: VaultTab.search, role: .search) {
        collection(.search)
          .searchable(text: query, prompt: Text(state.pages[.search]?.prompt ?? "Search"))
      }
    }
    .tint(Self.brand)
    .tabBarMinimizeBehavior(.onScrollDown)
    .tabViewSearchActivation(.searchTabSelection)
    .onChange(of: state.selection) { _, tab in
      if tab != .search { state.query = "" }
    }
  }

  @ViewBuilder private func pane(_ index: Int) -> some SwiftUI.View {
    if state.panes.indices.contains(index) {
      // Only the bar takes the brand color. "nil" does not reach a UIKit screen, so this names the system color.
      ReactPane(content: state.panes[index], home: index == 0).ignoresSafeArea().tint(.blue)
    }
  }

  private func collection(_ tab: VaultTab) -> some SwiftUI.View {
    NavigationStack {
      if let page = state.pages[tab] {
        VaultList(page: page, tab: tab, query: query, refresh: {
          await state.refresh { id in send(tab, "refresh", id) }
        }) { action, value in send(tab, action, value) }
      } else {
        ProgressView()
      }
    }
    // Only the bar takes the brand color. The screens inside keep the system one.
    .tint(nil)
  }
}
