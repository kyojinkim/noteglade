import SwiftUI

struct SignInScreen: SwiftUI.View {
  private enum Field { case email, password }
  let page: SignInPage
  let reply: ScreenReply
  @State private var email: String
  @State private var password = ""
  @State private var visible = false
  @State private var invalid = false
  @FocusState private var field: Field?

  init(page: SignInPage, reply: @escaping ScreenReply) {
    self.page = page
    self.reply = reply
    _email = State(initialValue: page.email)
  }

  private func submit() {
    guard !page.busy else { return }
    guard !email.trimmingCharacters(in: .whitespaces).isEmpty, !password.isEmpty else { invalid = true; return }
    field = nil
    invalid = false
    let secret = password
    password = ""
    visible = false
    reply("signIn", email, secret)
  }

  var body: some SwiftUI.View {
    NavigationStack {
      Form {
        if page.expired {
          Section {
            Label {
              VStack(alignment: .leading, spacing: 2) {
                Text("Session expired").font(.headline)
                Text("Sign in again to check access to this account.").font(.subheadline)
              }
            } icon: { Image(systemName: "exclamationmark.triangle.fill") }
              .foregroundStyle(.orange).accessibilityElement(children: .combine)
          }
        }
        Section {
          Label {
            VStack(alignment: .leading, spacing: 2) {
              Text(page.cloud ? "Baalda Cloud" : "Self-hosted").font(.subheadline).foregroundStyle(.secondary)
              Text(page.host).font(.headline)
            }
          } icon: { Image(systemName: page.cloud ? "cloud" : "server.rack") }
            .accessibilityElement(children: .combine)
        }
        Section {
          TextField("Email", text: $email)
            .keyboardType(.emailAddress).textContentType(.username).submitLabel(.next)
            .textInputAutocapitalization(.never).autocorrectionDisabled()
            .focused($field, equals: .email).onSubmit { field = .password }
          HStack {
            Group {
              if visible { TextField("Password", text: $password) } else { SecureField("Password", text: $password) }
            }
            .textContentType(.password).submitLabel(.go)
            .textInputAutocapitalization(.never).autocorrectionDisabled()
            .focused($field, equals: .password).onSubmit(submit)
            Button { visible.toggle(); field = .password } label: {
              Image(systemName: visible ? "eye.slash" : "eye").frame(minWidth: 44, minHeight: 32)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(visible ? "Hide password" : "Show password")
          }
        }.disabled(page.busy)
        if let error = invalid ? "Enter your email and password." : page.error {
          Section { ErrorText(text: error) }
        }
      }
      .navigationTitle("Sign in")
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button { reply("back", "", "") } label: { Image(systemName: "chevron.left") }
            .accessibilityLabel("Server").disabled(page.busy)
        }
      }
      .scrollDismissesKeyboard(.interactively)
      .safeAreaBar(edge: .bottom) {
        ConfirmBar(title: page.expired ? "Sign in again" : "Sign in",
                   note: "Your password is sent only to the server above.", busy: page.busy, action: submit)
      }
    }
  }
}
