import SwiftUI

struct VaultList: View {
  let page: VaultPage
  let tab: VaultTab
  @Binding var query: String
  var picking = false
  var refresh: (@MainActor () async -> Void)? = nil
  let send: VaultAction

  var isRoot: Bool { page.folder.isEmpty && !page.history }
  var isSearch: Bool { tab == .search }
  var hasFilter: Bool { page.filter != page.filters.first }
  private var parent: String {
    page.folder.split(separator: "/").dropLast().joined(separator: "/")
  }

  private var subtitle: String { page.offline ? "Offline · Saved items only" : page.vault }

  var body: some View {
    if isSearch {
      // Keep the system search field in the tab bar.
      rows
        .safeAreaBar(edge: .top, spacing: 0) {
          if let scope = page.searchScope, !page.offline || page.scopeFolder != nil {
            Picker("Search in", selection: Binding(get: { scope }, set: { send("scope", $0) })) {
              if !page.offline { Text("Vault").tag("vault") }
              if let path = page.scopeFolder {
                Text("Folder").accessibilityLabel("Folder, " + path).tag("folder")
              }
              Text("Saved").tag("saved")
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
          }
        }
        .modifier(PinnedVaultHeader(title: page.title, subtitle: subtitle) {
          if !page.term.isEmpty { filterMenu; layoutButton }
        })
    } else if picking {
      rows
        .safeAreaBar(edge: .top, spacing: 0) { searchField }
        .modifier(PinnedVaultHeader(title: page.title, subtitle: subtitle,
                                    back: { if isRoot { send("close", "") } else { send("ancestor", parent) } }) {})
    } else {
      rows.modifier(PinnedVaultHeader(title: page.title, subtitle: subtitle,
                                      back: isRoot ? nil : { send("ancestor", parent) }) {
        if !parent.isEmpty {
          Menu {
            Button("Browse") { send("ancestor", "") }
            let parts = parent.split(separator: "/")
            ForEach(parts.indices, id: \.self) { index in
              Button(String(parts[index])) { send("ancestor", parts[...index].joined(separator: "/")) }
            }
          } label: { VaultHeaderIcon(symbol: "folder").foregroundStyle(Color.primary) }
            .buttonStyle(.plain)
            .accessibilityLabel("Go to folder")
        }
        filterMenu
        if !isRoot || tab == .gallery { layoutButton }
      })
    }
  }

  private var sorts: Bool { tab == .gallery || page.rows.contains { $0.kind == "folders" } }
  private var filters: Bool { !page.history && (!isRoot || tab != .browse) }

  // One menu holds every way to arrange the list.
  @ViewBuilder private var filterMenu: some View {
    if sorts || filters {
      Menu {
        if filters {
          Section("Show") { choices(page.filters, selected: page.filter, action: "filter") }
        }
        if sorts {
          Section(tab == .gallery ? "Sort" : "Sort folders") { choices(page.orders, selected: page.order, action: "sort") }
        }
      } label: {
        VaultHeaderIcon(symbol: "line.3.horizontal.decrease")
          .foregroundStyle(filters && hasFilter ? Color.blue : Color.primary)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(!filters ? "Sort folders" : sorts ? "Filter and sort" : "Filter documents")
      .accessibilityValue([filters ? page.filter : nil, sorts ? page.order : nil].compactMap { $0 }.joined(separator: ", "))
    }
  }

  private var layoutButton: some View {
    VaultHeaderButton(label: page.grid ? "Show list" : "Show previews",
                      symbol: page.grid ? "list.bullet" : "square.grid.2x2") { send("layout", "") }
  }

  private var searchField: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
      TextField(page.prompt, text: $query)
        .textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.search)
      if !query.isEmpty {
        Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
          .buttonStyle(.plain).accessibilityLabel("Clear")
      }
    }
    .padding(.horizontal, 14).frame(minHeight: 44)
    .glassEffect(.regular.interactive(), in: Capsule())
    .padding(.horizontal, 16).padding(.bottom, 8)
  }

  private var rows: some View {
    List {
      if page.missing {
        ContentUnavailableView {
          Label("Folder unavailable", systemImage: "folder.badge.questionmark")
        } actions: { Button("Browse") { send("root", "") } }
      } else if page.loading {
        ProgressView("Searching").frame(maxWidth: .infinity).listRowSeparator(.hidden)
      } else if let error = page.error {
        VStack(spacing: 12) {
          Text(error).multilineTextAlignment(.center)
          Button("Try again") { send("retry", "") }
        }.frame(maxWidth: .infinity)
      } else if isSearch && page.term.isEmpty && page.rows.isEmpty {
        ContentUnavailableView(page.prompt, systemImage: "magnifyingglass",
          description: Text(page.searchScope == "saved" ? "Search items saved on this iPhone." :
            page.searchScope == "folder" ? "Includes subfolders." : "Search your notes and files."))
          .listRowSeparator(.hidden)
      } else {
        ForEach(page.rows) { row in
          content(row)
            .listRowInsets(EdgeInsets(top: inset(row), leading: 16, bottom: inset(row), trailing: 16))
            .listRowSeparator(.hidden)
        }
      }
    }
    .listStyle(.plain)
    .environment(\.defaultMinListRowHeight, 0)
    .scrollDismissesKeyboard(.interactively)
    .refreshable {
      if let refresh { await refresh() }
      else { send("refresh", "") }
    }
    .id("\(page.reset)-\(page.history)-\(page.folder)")
    .accessibilityIdentifier("\(tab.rawValue)-list")
  }

  private func choices(_ values: [String], selected: String, action: String) -> some View {
    ForEach(values, id: \.self) { value in
      Button { send(action, value) } label: {
        if value == selected { Label(value, systemImage: "checkmark") }
        else { Text(value) }
      }
    }
  }
}
