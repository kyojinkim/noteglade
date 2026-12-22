import SwiftUI

// Written by scripts/licenses.mjs and loaded only when this screen opens.
private struct Licenses: Decodable {
  struct Own: Decodable { let license, notice: [String] }
  struct Package: Decodable, Identifiable {
    let name, version, license: String
    let text: Int
    // Set for a library that only one platform contains.
    let platform: String?
    var id: String { name + "@" + version }
  }
  let own: Own
  let packages: [Package]
  let texts: [[String]]

  static func load() -> Licenses? {
    guard let folder = Bundle.main.url(forResource: "ReaderLicenses", withExtension: "bundle"),
          let file = Bundle(url: folder)?.url(forResource: "licenses", withExtension: "json"),
          let data = try? Data(contentsOf: file) else { return nil }
    guard let all = try? JSONDecoder().decode(Licenses.self, from: data) else { return nil }
    return Licenses(own: all.own, packages: all.packages.filter { ($0.platform ?? "ios") == "ios" }, texts: all.texts)
  }
}

struct LicensesScreen: View {
  @State private var licenses: Licenses?
  @State private var failed = false
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    List {
      Group {
        if let licenses {
          Section("NoteGlade") {
            link("License", "Apache-2.0", licenses.own.license)
            link("Notice", "Includes code adapted from Baalda", licenses.own.notice)
          }
          Section("Libraries") {
            ForEach(licenses.packages) { item in
              link(item.name, item.version + " · " + item.license, licenses.texts[item.text])
            }
          }
        } else if failed {
          Text("The licenses could not be loaded.")
            .foregroundStyle(.secondary)
        }
      }.listRowSeparator(.hidden)
    }
    .listSectionSpacing(20)
    .contentMargins(.top, 8, for: .scrollContent)
    .contentMargins(.bottom, 16, for: .scrollContent)
    .modifier(PinnedVaultHeader(title: "Open-source licenses", subtitle: "Settings", back: { dismiss() }) {})
    .onAppear { if licenses == nil { licenses = Licenses.load(); failed = licenses == nil } }
  }

  private func link(_ name: String, _ detail: String, _ text: [String]) -> some View {
    NavigationLink {
      LicenseText(name: name, detail: detail, text: text)
    } label: {
      VStack(alignment: .leading, spacing: 2) {
        Text(name)
        Text(detail).font(.footnote).foregroundStyle(.secondary)
      }
    }
  }
}

private struct LicenseText: View {
  let name, detail: String
  let text: [String]
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 12) {
        ForEach(text.indices, id: \.self) { Text(text[$0]) }
      }
      .font(.subheadline)
      .textSelection(.enabled)
      .padding(.horizontal, 20)
    }
    .contentMargins(.top, 8, for: .scrollContent)
    .contentMargins(.bottom, 16, for: .scrollContent)
    .modifier(PinnedVaultHeader(title: name, subtitle: detail, back: { dismiss() }) {})
  }
}
