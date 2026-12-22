import ExpoModulesCore
import SwiftUI

@MainActor
private final class ScreenState: ObservableObject {
  @Published var page: ScreenPage?
}

final class ReaderScreenView: ReaderHostView {
  override var safeAreaRegions: SafeAreaRegions {
    // React already places the bar above the home indicator.
    if case .bar = state.page { return [] }
    return .all
  }
  private let state = ScreenState()
  let onScreenAction = EventDispatcher()

  func update(_ json: String) {
    state.page = try? JSONDecoder().decode(ScreenPage.self, from: Data(json.utf8))
  }

  override func content() -> AnyView {
    return AnyView(ScreenContent(state: state) { [weak self] action, value, detail in
      self?.onScreenAction(["action": action, "value": value, "detail": detail])
    })
  }
}

private struct ScreenContent: SwiftUI.View {
  @ObservedObject var state: ScreenState
  let reply: ScreenReply

  var body: some SwiftUI.View {
    switch state.page {
    case .connect(let page): ConnectScreen(page: page, reply: reply)
    case .signIn(let page): SignInScreen(page: page, reply: reply)
    case .vaults(let page): VaultsScreen(page: page, reply: reply)
    case .status(let page): StatusScreen(page: page, reply: reply)
    case .bar(let page): ToolBar(page: page, reply: reply)
    case .home(let page): HomeChooser(page: page, reply: reply)
    case .settings(let page): SettingsScreen(page: page) { action, value in reply(action, value, "") }
    case nil: EmptyView()
    }
  }
}

private struct VaultsScreen: SwiftUI.View {
  let page: VaultsPage
  let reply: ScreenReply

  var body: some SwiftUI.View {
    NavigationStack {
      if page.switching {
        list.modifier(PinnedVaultHeader(title: "Switch vault", subtitle: "", back: { reply("back", "", "") }) {
          VaultHeaderButton(label: "Reload vaults", symbol: "arrow.clockwise") { reply("reload", "", "") }
            .disabled(page.busy)
        })
      } else {
        list.navigationTitle("Choose a vault").toolbar {
          ToolbarItem(placement: .topBarLeading) {
            Button("Sign out", role: .destructive) { reply("signOut", "", "") }
          }
          ToolbarItem(placement: .topBarTrailing) {
            if page.busy {
              ProgressView()
            } else {
              Button { reply("reload", "", "") } label: { Image(systemName: "arrow.clockwise") }
                .accessibilityLabel("Reload vaults")
            }
          }
        }
      }
    }
  }

  private var list: some SwiftUI.View {
    List {
      Group {
        if let error = page.error {
          Section {
            ErrorText(text: error)
            Button("Try again") { reply("reload", "", "") }
          }
        }
        Section {
          if page.vaults.isEmpty, page.error == nil {
            if page.busy {
              HStack(spacing: 12) { ProgressView(); Text("Checking access…").foregroundStyle(.secondary) }
            } else {
              Text(page.offline ? "No downloads are available. Reconnect to verify access or save a file." :
                "There are no accessible vaults for this account.").foregroundStyle(.secondary)
            }
          }
          ForEach(page.vaults) { vault in
            Button { reply("open", vault.id, "") } label: {
              HStack(spacing: 14) {
                Image(systemName: vault.work ? "briefcase" : "square.stack.3d.up")
                  .font(.title3).foregroundStyle(vault.work ? .green : .accentColor).frame(width: 30)
                Text(vault.name).font(.headline).foregroundStyle(.primary)
                Spacer(minLength: 0)
                if vault.id == page.current {
                  Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(.tint)
                } else {
                  Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                }
              }.frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel(vault.name)
            .accessibilityAddTraits(vault.id == page.current ? .isSelected : [])
          }
        } header: {
          VStack(alignment: .leading, spacing: 2) {
            Text(page.email).font(.headline).foregroundStyle(.primary)
            Text(page.host + (page.offline ? " · Available offline" : "")).font(.footnote)
          }.textCase(nil).padding(.bottom, 6)
        }
      }.listRowSeparator(.hidden)
    }
    .disabled(page.busy)
  }
}

private struct StatusScreen: SwiftUI.View {
  let page: StatusPage
  let reply: ScreenReply

  var body: some SwiftUI.View {
    if page.busy {
      VStack(spacing: 14) {
        ProgressView()
        if !page.title.isEmpty { Text(page.title).font(.subheadline).foregroundStyle(.secondary) }
      }.frame(maxWidth: .infinity, maxHeight: .infinity)
    } else {
      ContentUnavailableView {
        Label(page.title, systemImage: page.icon ?? "exclamationmark.triangle")
      } description: {
        if let detail = page.detail { Text(detail) }
        if let error = page.error { Text(error).foregroundStyle(.red) }
      } actions: {
        ForEach(page.actions, id: \.id) { action in
          let button = Button(action.label, role: action.role == "destructive" ? .destructive : nil) {
            reply(action.id, "", "")
          }.controlSize(.large)
          if action.role == "primary" { button.buttonStyle(.glassProminent) } else { button.buttonStyle(.glass) }
        }
      }
    }
  }
}
