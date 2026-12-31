import ExpoModulesCore
import SwiftUI

@MainActor
private final class NoteState: ObservableObject {
  var visibleRows: [Int: Set<Int>] = [:]
  @Published var page: NotePage?
  @Published var blocks: [NoteBlock] = []
}

// The scroll view and the bar share one SwiftUI hierarchy, so the system
// applies its own scroll edge effect behind the title.
final class ReaderNoteView: ReaderHostView {
  override var safeAreaRegions: SafeAreaRegions { .container }
  private let state = NoteState()
  let onNoteAction = EventDispatcher()

  func update(_ json: String) {
    state.page = try? JSONDecoder().decode(NotePage.self, from: Data(json.utf8))
  }

  func updateBlocks(_ json: String) {
    state.blocks = (try? JSONDecoder().decode([NoteBlock].self, from: Data(json.utf8))) ?? []
  }

  override func content() -> AnyView {
    return AnyView(NoteScreen(state: state) { [weak self] action, value in
      self?.onNoteAction(["action": action, "value": value])
    })
  }
}

private struct NoteScreen: SwiftUI.View {
  @ObservedObject var state: NoteState
  let send: VaultAction
  // Follows the block at the top of the visible area.
  @State private var position = ScrollPosition(idType: Int.self)
  @State private var touched = false

  var body: some SwiftUI.View {
    NavigationStack {
      if let page = state.page {
        ScrollViewReader { scroller in
          ScrollView {
            if page.loading {
              ProgressView().frame(maxWidth: .infinity).padding(.top, 80)
            } else if let error = page.error {
              ContentUnavailableView {
                Label("Couldn’t open this note", systemImage: "exclamationmark.triangle")
              } description: { Text(error) } actions: {
                Button("Try again") { send("retry", "") }.buttonStyle(.bordered)
              }.padding(.top, 40)
            } else if page.empty {
              ContentUnavailableView("This note is empty.", systemImage: "doc.text").padding(.top, 40)
            } else {
              NoteBody(blocks: state.blocks, page: page, send: send) { block, row, visible in
                if visible { state.visibleRows[block, default: []].insert(row) }
                else {
                  state.visibleRows[block]?.remove(row)
                  if state.visibleRows[block]?.isEmpty == true { state.visibleRows.removeValue(forKey: block) }
                }
              }
                .task(id: state.blocks.count) {
                  guard !page.raw, let start = page.start, state.blocks.indices.contains(start),
                        start > 0 || (page.startRow ?? 0) > 0 else { return }
                  // The first jump uses estimated heights. Correct it once the blocks around it exist.
                  for delay in [0, 60, 120, 240] {
                    try? await Task.sleep(for: .milliseconds(delay))
                    if touched || Task.isCancelled { return }
                    if delay > 0, let row = page.startRow, row > 0 {
                      scroller.scrollTo(TableRowID(block: start, row: row), anchor: .top)
                    } else {
                      scroller.scrollTo(start, anchor: .top)
                    }
                  }
                }
            }
          }
          // The source has a different length, so start it from the top.
          .id(page.raw)
          .scrollPosition($position, anchor: .top)
          .onScrollPhaseChange { _, phase in
            if phase == .interacting { touched = true }
            if phase == .idle, let block = position.viewID(type: Int.self) ?? state.visibleRows.keys.min() {
              let row = state.visibleRows[block]?.min() ?? 0
              send("position", "\(block):\(row)")
            }
          }
          .contentMargins(.bottom, page.full ? 66 : 18, for: .scrollContent)
          .modifier(PinnedVaultHeader(title: page.title, subtitle: page.detail, info: page.info,
                                      back: page.home ? nil : { send("back", "") }, hidden: page.full) {
            VaultHeaderButton(label: "Full screen", symbol: "arrow.up.left.and.arrow.down.right") { send("full", "") }
            VaultHeaderButton(label: "Document options", symbol: "ellipsis") { send("options", "") }
          })
          .alert("Link unavailable", isPresented: Binding(get: { page.linkError != nil },
                                                          set: { if !$0 { send("linkError", "") } })) {
            Button("OK") {}
          } message: { Text(page.linkError ?? "") }
        }
      }
    }
    .environment(\.openURL, OpenURLAction { url in
      // Only links built below use this scheme. The index is resolved again in TypeScript.
      if url.scheme == "reader-link" { send("link", url.host() ?? "") }
      if url.scheme == "reader-web" { send("web", url.host() ?? "") }
      return .handled
    })
  }
}
