import Foundation

enum ScreenPage: Decodable {
  case connect(ConnectPage), signIn(SignInPage), vaults(VaultsPage), status(StatusPage), bar(BarPage), home(VaultPage)
  case settings(SettingsPage)

  private enum Key: CodingKey { case kind }

  init(from decoder: Decoder) throws {
    let kind = try decoder.container(keyedBy: Key.self).decode(String.self, forKey: .kind)
    switch kind {
    case "connect": self = .connect(try ConnectPage(from: decoder))
    case "signIn": self = .signIn(try SignInPage(from: decoder))
    case "vaults": self = .vaults(try VaultsPage(from: decoder))
    case "status": self = .status(try StatusPage(from: decoder))
    case "bar": self = .bar(try BarPage(from: decoder))
    case "home": self = .home(try VaultPage(from: decoder))
    case "settings": self = .settings(try SettingsPage(from: decoder))
    default:
      throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Unknown screen"))
    }
  }
}

struct ConnectPage: Decodable {
  let initial: String
  let cloud, busy: Bool
  let error: String?
}

struct SignInPage: Decodable {
  let host, email: String
  let cloud, expired, busy: Bool
  let error: String?
}

struct VaultsPage: Decodable {
  struct Vault: Decodable, Identifiable { let id, name: String; let work: Bool }
  let email, host: String
  let switching, offline, busy: Bool
  let current, error: String?
  let vaults: [Vault]
}

struct StatusPage: Decodable {
  struct Action: Decodable { let id, label: String; let role: String? }
  let title: String
  let detail, icon, error: String?
  let busy: Bool
  let actions: [Action]
}

struct BarPage: Decodable {
  struct Item: Decodable {
    let id, label: String
    let icon, text, value: String?
    let disabled: Bool?
  }
  let groups: [[Item]]
}

typealias ScreenReply = (_ action: String, _ value: String, _ detail: String) -> Void
