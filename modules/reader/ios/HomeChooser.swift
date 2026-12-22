import SwiftUI

// Choosing Home reuses the Browse list and only offers notes and HTML pages.
struct HomeChooser: SwiftUI.View {
  let page: VaultPage
  let reply: ScreenReply
  @State private var query = ""

  var body: some SwiftUI.View {
    NavigationStack {
      VaultList(page: page, tab: .browse, query: $query, picking: true) { action, value in reply(action, value, "") }
    }
    .onChange(of: query) { _, value in if value != page.term { reply("query", value, "") } }
    // Entering a folder starts a new search there.
    .onChange(of: page.folder) { query = page.term }
  }
}
