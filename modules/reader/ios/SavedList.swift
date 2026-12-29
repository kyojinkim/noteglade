import ExpoModulesCore
import SwiftUI

// Projection of the current visible rows. Filtering, storage, revocation and
// all file operations stay in TypeScript.
private struct SavedPage: Decodable {
  struct Row: Decodable, Identifiable {
    let id, title, status, icon, label: String
    let warning: String?
  }
  let vault, summary, filter: String
  let filters: [String]
  let hidden, total: Int
  let busy, full, offline, allowed: Bool
  let matches: String?
  let rows: [Row]
}

@MainActor
private final class SavedState: ObservableObject {
  @Published var page: SavedPage?
}

final class SavedListView: ReaderHostView {
  override var safeAreaRegions: SafeAreaRegions { .container }
  private let state = SavedState()
  let onSavedAction = EventDispatcher()
  func update(_ json: String) {
    state.page = try? JSONDecoder().decode(SavedPage.self, from: Data(json.utf8))
  }

  override func content() -> AnyView {
    return AnyView(SavedList(state: state) { [weak self] action, value in
      self?.onSavedAction(["action": action, "value": value])
    })
  }
}

private struct SavedList: View {
  @ObservedObject var state: SavedState
  let send: VaultAction

  var body: some View {
    NavigationStack {
      if let page = state.page {
        List {
          if page.full { notice("Not enough storage to update", symbol: "exclamationmark.triangle", page) }
          if page.hidden > 0 {
            notice("\(page.hidden) \(page.hidden == 1 ? "item" : "items") hidden until access is confirmed", symbol: "lock", page, retry: !page.full)
          }
          if page.total > 0 {
            if page.rows.isEmpty {
              ContentUnavailableView {
                Label("No matches", systemImage: "line.3.horizontal.decrease")
              } actions: {
                Button("Clear filter") { send("clear", "") }
              }
            }
            let firstReady = page.rows.first { $0.warning == nil }?.id
            ForEach(page.rows) { row in
              if row.id == firstReady { 
                SectionTitle(text: "Ready offline") { Text(page.matches ?? "") }
                  .listRowInsets(insets(2)).listRowSeparator(.hidden)
              }
              download(row).listRowInsets(insets(2)).listRowSeparator(.hidden)
            }
          } else if page.hidden == 0 {
            ContentUnavailableView {
              Label("Nothing saved yet", systemImage: "arrow.down.circle")
            } description: {
              Text(page.offline ? "Connect to your vault to save files for offline use." :
                (page.allowed ? "Open a file and choose Save offline to read it without a connection." :
                  "Turn on Allow downloads in Settings to save files on this iPhone."))
            } actions: {
              Button(page.offline ? "Retry connection" : page.allowed ? "Browse files" : "Storage settings") {
                send("empty", "")
              }.disabled(page.busy && page.offline)
            }.listRowSeparator(.hidden)
          }
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, 0)
        // The system already keeps the list clear of the tab bar.
        .contentMargins(.bottom, 16, for: .scrollContent)
        .modifier(PinnedVaultHeader(title: "Saved items", subtitle: page.summary, back: { send("back", "") }) {
          if page.total > 0 {
            Menu {
              Picker("File type", selection: Binding(get: { page.filter }, set: { send("filter", $0) })) {
                ForEach(page.filters, id: \.self) { Text($0).tag($0) }
              }
            } label: {
              VaultHeaderIcon(symbol: "line.3.horizontal.decrease")
                .foregroundStyle(page.filter == page.filters.first ? Color.primary : Color.blue)
            }
            .buttonStyle(.plain).accessibilityLabel("File type, \(page.filter)")
            VaultHeaderButton(label: "Storage details for \(page.vault)", symbol: "internaldrive") {
              send("storage", "")
            }
          }
        })
      }
    }
  }

  // One button is enough for both notices, because it checks everything again.
  private func notice(_ text: String, symbol: String, _ page: SavedPage, retry: Bool = true) -> some View {
    HStack {
      Label(text, systemImage: symbol).font(.subheadline)
      Spacer()
      if !retry {
      } else if page.busy {
        ProgressView()
      } else {
        Button(page.offline ? "Retry connection" : "Retry") { send("retry", "") }
      }
    }
  }

  private func insets(_ vertical: CGFloat) -> EdgeInsets {
    EdgeInsets(top: vertical, leading: 16, bottom: vertical, trailing: 16)
  }

  private func download(_ row: SavedPage.Row) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Button {
          send("open", row.id)
        } label: {
          HStack(spacing: 12) {
            FileTile(symbol: row.icon)
            VStack(alignment: .leading, spacing: 2) {
              Text(row.title).lineLimit(2)
              Text(row.status).font(.footnote).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
          }.frame(minHeight: 48).contentShape(Rectangle())
        }.accessibilityLabel(row.label)
        Button {
          send("manage", row.id)
        } label: {
          Image(systemName: "ellipsis").foregroundStyle(.secondary)
            .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }.accessibilityLabel("Manage \(row.title)")
      }
      if let warning = row.warning {
        HStack {
          Label(warning, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
          Spacer()
          Button("Review") { send("manage", row.id) }.foregroundStyle(.tint)
        }.font(.subheadline)
      }
    }.buttonStyle(.plain)
  }
}
