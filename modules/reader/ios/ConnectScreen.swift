import SwiftUI

struct ConnectScreen: SwiftUI.View {
  let page: ConnectPage
  let reply: ScreenReply
  @State private var cloud: Bool
  @State private var address: String
  @State private var submitted: String?
  @FocusState private var editing: Bool
  @Environment(\.dynamicTypeSize) private var typeSize

  init(page: ConnectPage, reply: @escaping ScreenReply) {
    self.page = page
    self.reply = reply
    _cloud = State(initialValue: page.cloud)
    _address = State(initialValue: page.initial)
  }

  private var destination: String { cloud ? "cloud" : address }
  // Hide an old failure once the destination changes.
  private var error: String? { submitted == nil || submitted == destination ? page.error : nil }

  private func submit() {
    guard !page.busy else { return }
    editing = false
    if !cloud { address = completeServerAddress(address) }
    submitted = destination
    reply(cloud ? "cloud" : "server", cloud ? "" : address, "")
  }

  var body: some SwiftUI.View {
    NavigationStack {
      Form {
        Section {
          choice("Self-hosted", "Use your own server address.", "server.rack", managed: false).listRowSeparator(.hidden)
          choice("Baalda Cloud", "Use your cloud account.", "cloud", managed: true).listRowSeparator(.hidden)
        } header: {
          Text("Where do you sync your notes?").textCase(nil)
        } footer: {
          if cloud { Text("No server address needed. Cloud sign-in is unverified in this build.") }
        }
        if !cloud {
          Section {
            TextField("https://notes.example.org", text: $address)
              .accessibilityLabel("Server URL")
              .keyboardType(.URL).textContentType(.URL).submitLabel(.go)
              .textInputAutocapitalization(.never).autocorrectionDisabled()
              .focused($editing).onSubmit(submit).disabled(page.busy)
          } header: {
            Text("Server URL").textCase(nil)
          } footer: {
            if error == nil { Text("Use the HTTPS address you set up in Baalda.") }
          }
        }
        if let error { Section { ErrorText(text: error) } }
      }
      .navigationTitle("Connect to Baalda")
      .scrollDismissesKeyboard(.interactively)
      .safeAreaBar(edge: .bottom) {
        ConfirmBar(title: "Continue to sign in", note: "Read-only access · No edits or uploads", busy: page.busy, action: submit)
      }
    }
  }

  private func choice(_ name: String, _ detail: String, _ icon: String, managed: Bool) -> some SwiftUI.View {
    Button { editing = false; cloud = managed } label: {
      HStack(spacing: 14) {
        if !typeSize.isAccessibilitySize {
          Image(systemName: icon).font(.title3).foregroundStyle(.tint).frame(width: 30)
        }
        VStack(alignment: .leading, spacing: 2) {
          Text(name).font(.headline).foregroundStyle(.primary)
          Text(detail).font(.subheadline).foregroundStyle(.secondary)
        }
        Spacer(minLength: 0)
        Image(systemName: cloud == managed ? "checkmark.circle.fill" : "circle")
          .foregroundStyle(cloud == managed ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary)).font(.title3)
      }.padding(.vertical, 4).contentShape(Rectangle())
    }
    .buttonStyle(.plain).disabled(page.busy)
    .accessibilityLabel(name).accessibilityHint(detail)
    .accessibilityAddTraits(cloud == managed ? .isSelected : [])
  }
}

private func completeServerAddress(_ input: String) -> String {
  let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
  if value.isEmpty || value.hasPrefix("/") { return value }
  // Leave a missing scheme colon for validation instead of probing a host named "https".
  let lower = value.lowercased()
  if lower.hasPrefix("https//") || lower.hasPrefix("http//") { return value }
  // A host followed by a numeric port is not a URL scheme.
  if value.range(of: "^[A-Za-z][A-Za-z0-9+.-]*:(?![0-9]+(?:/|$))", options: .regularExpression) != nil { return value }
  return "https://" + value
}
