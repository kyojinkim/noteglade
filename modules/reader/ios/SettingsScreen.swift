import SwiftUI

struct SettingsPage: Decodable {
  struct Dashboard: Decodable, Identifiable { let id, title, path: String }
  struct Downloads: Decodable { let allowed: Bool; let usage: String }
  struct Returning: Decodable {
    struct Choice: Decodable, Identifiable { let id, label: String }
    // Nil until the stored choice is known.
    let limit: String?
    let choices: [Choice]
    let note: String
  }
  let vault, host, email, home, version: String
  let cloud, personal: Bool
  let recent: Int
  let downloads: Downloads?
  let returning: Returning
  // "loading", "failed" or "ready". Nil when this vault has no approval store.
  let access: String?
  let dashboards: [Dashboard]
}

struct SettingsScreen: SwiftUI.View {
  let page: SettingsPage
  let send: VaultAction
  @State private var clearing = false
  @State private var revoking: SettingsPage.Dashboard?

  var body: some SwiftUI.View {
    NavigationStack { list }
  }

  private var list: some SwiftUI.View {
    List {
      Group {
        Section {
          HStack(spacing: 14) {
            Text(page.email.prefix(1).uppercased())
              .font(.title2.weight(.semibold)).foregroundStyle(.tint)
              .frame(width: 52, height: 52)
              .background(.tint.opacity(0.14), in: Circle())
              .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
              Text(page.email).font(.headline)
              HStack(spacing: 6) {
                Image(systemName: page.cloud ? "cloud" : "server.rack")
                Text(page.cloud ? "Baalda Cloud" : "Self-hosted")
              }.font(.subheadline).foregroundStyle(.secondary)
              Text(page.host).font(.footnote).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
            }
          }.accessibilityElement(children: .combine)
        }
        Section("Vault & Home") {
          row("Vault", "square.stack.3d.up", value: page.vault) { send("switch", "") }
          row("Home", "house", value: page.home, detail: page.personal ? "This iPhone only" : "Vault default") {
            send("home", "")
          }
          if page.personal {
            command("Use vault default", "arrow.uturn.backward") { send("resetHome", "") }
          }
          command("Refresh vault", "arrow.clockwise") { send("refresh", "") }
        }
        if let access = page.access { dashboards(access) }
        if let downloads = page.downloads {
          Section {
            Toggle(isOn: Binding(get: { downloads.allowed }, set: { send("downloads", $0 ? "on" : "off") })) {
              Label("Allow downloads", systemImage: "arrow.down.circle")
            }
            // The screen names its tint, and a switch would follow it. This keeps the system green.
            .toggleStyle(SwitchToggleStyle(tint: .green))
            row("Saved items", "iphone", value: downloads.usage) { send("saved", "") }
          } header: {
            Text("Offline access")
          } footer: {
            Text(downloads.allowed ? "You choose what to save. Turning off downloads won’t remove saved files." :
              "New downloads are off. You can still open saved files on this iPhone.")
          }
        }
        Section {
          Picker(selection: Binding(get: { page.returning.limit ?? "" }, set: { send("return", $0) })) {
            ForEach(page.returning.choices) { Text($0.label).tag($0.id) }
          } label: {
            Label("Return to last place", systemImage: "bookmark")
          }
          .pickerStyle(.menu).disabled(page.returning.limit == nil)
        } header: {
          Text("When the app restarts")
        } footer: {
          Text(page.returning.note)
        }
        Section("On this iPhone") {
          if page.recent > 0 {
            Button(role: .destructive) { clearing = true } label: {
              Label("Clear recently opened", systemImage: "clock.arrow.circlepath").foregroundStyle(.red)
            }
            .confirmationDialog("Clear recently opened?", isPresented: $clearing, titleVisibility: .visible) {
              Button("Clear", role: .destructive) { send("clear", "") }
            } message: {
              Text("\(page.recent) \(page.recent == 1 ? "item" : "items") will be removed from the list. Your files stay in the vault.")
            }
          } else {
            Label("No recent documents", systemImage: "clock").foregroundStyle(.secondary)
          }
        }
        Section("About") {
          Label(page.version, systemImage: "info.circle")
          NavigationLink { LicensesScreen() } label: {
            Label("Open-source licenses", systemImage: "doc.text")
          }
        }
        Section {
          Button("Sign out", role: .destructive) { send("signOut", "") }.frame(maxWidth: .infinity)
        }
      }.listRowSeparator(.hidden)
    }
    .contentMargins(.top, 8, for: .scrollContent)
    .contentMargins(.bottom, 16, for: .scrollContent)
    .listSectionSpacing(20)
    .modifier(PinnedVaultHeader(title: "Settings", subtitle: page.vault) {})
    .alert("Revoke note access?", isPresented: Binding(get: { revoking != nil }, set: { if !$0 { revoking = nil } }),
           presenting: revoking) { item in
      Button("Cancel", role: .cancel) {}
      Button("Revoke", role: .destructive) { send("revoke", item.id) }
    } message: { Text($0.path + " will ask again before reading other notes.") }
  }

  @ViewBuilder private func dashboards(_ access: String) -> some SwiftUI.View {
    Section {
      if access == "failed" {
        Button { send("reload", "") } label: {
          Label("Retry loading permissions", systemImage: "arrow.clockwise")
        }
      } else if page.dashboards.isEmpty {
        Text(access == "loading" ? "Loading…" : "No approved dashboards").foregroundStyle(.secondary)
      }
      ForEach(page.dashboards) { item in
        HStack(spacing: 12) {
          Image(systemName: "checkmark.shield").foregroundStyle(.tint).frame(width: 26)
          VStack(alignment: .leading, spacing: 2) {
            Text(item.title)
            Text(item.path).font(.footnote).foregroundStyle(.secondary)
          }
          Spacer(minLength: 0)
          Button("Revoke", role: .destructive) { revoking = item }
            .buttonStyle(.borderless)
            .accessibilityLabel("Revoke access for " + item.path)
        }
      }
    } header: {
      Text("Dashboard access")
    } footer: {
      if !page.dashboards.isEmpty {
        Text("These dashboards can read notes you can open in \(page.vault). A change to the HTML or scripts requires approval again.")
      }
    }
  }

  // Acts at once. Only a row that opens another screen has a chevron.
  private func command(_ title: String, _ icon: String, action: @escaping () -> Void) -> some SwiftUI.View {
    Button(action: action) {
      Label { Text(title).foregroundStyle(Color.primary) } icon: { Image(systemName: icon) }
    }
  }

  private func row(_ title: String, _ icon: String, value: String? = nil, detail: String? = nil,
                   action: @escaping () -> Void) -> some SwiftUI.View {
    Button(action: action) {
      HStack(spacing: 8) {
        Label {
          VStack(alignment: .leading, spacing: 2) {
            Text(title).foregroundStyle(.primary)
            if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
          }
        } icon: { Image(systemName: icon).foregroundStyle(.tint) }
        Spacer(minLength: 8)
        if let value { Text(value).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle) }
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
      }.contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .ignore)
    .accessibilityAddTraits(.isButton)
    .accessibilityLabel(title)
    .accessibilityValue([value, detail].compactMap { $0 }.joined(separator: ", "))
  }
}
