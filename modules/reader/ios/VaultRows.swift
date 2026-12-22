import SwiftUI

extension VaultList {
  func inset(_ row: VaultPage.Row) -> CGFloat {
    switch row.kind {
    case "grid": 6
    default: 2
    }
  }

  @ViewBuilder func content(_ row: VaultPage.Row) -> some View {
    switch row.kind {
    case "folders":
      Button { send("fold", "") } label: {
        SectionTitle(text: "Folders") {
          Image(systemName: page.folded ? "chevron.right" : "chevron.down").font(.footnote.weight(.semibold))
        }
      }.buttonStyle(.plain).accessibilityLabel("Folders").accessibilityValue(page.folded ? "Collapsed" : "Expanded")

    case "folder":
      if let folder = row.folder {
        Button { send("folder", folder.path) } label: {
          HStack(spacing: 12) {
            FileTile(symbol: "folder.fill")
            VStack(alignment: .leading, spacing: 2) {
              Text(folder.name).lineLimit(2)
              if let place = folder.place {
                Text(place).font(.footnote).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
              }
            }
            Spacer(minLength: 8)
            Text(folder.count, format: .number).font(.subheadline).foregroundStyle(.secondary)
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
          }.frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier("folder-" + folder.path)
      }
    case "places":
      SectionTitle(text: "Folders") { Text(row.count ?? 0, format: .number).monospacedDigit() }
        .accessibilityElement(children: .combine)
    case "morePlaces":
      Button("Show more folders (\(row.count ?? 0))") { send("places", "") }
        .frame(maxWidth: .infinity, minHeight: 44).buttonStyle(.borderless)
    case "heading":
      SectionTitle(text: page.heading) { Text(page.count, format: .number).monospacedDigit() }
        .accessibilityElement(children: .combine)
    case "recent":
      SectionTitle(text: "Recently opened") {
        Button("See all") { send("recent", "") }.buttonStyle(.borderless)
      }
    case "notice":
      if let notice = row.notice {
        HStack(spacing: 10) {
          if notice.busy == true { ProgressView() }
          Text(notice.text).font(.subheadline).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
          if let label = notice.label, let action = notice.action {
            Button(label) { send(action, "") }.font(.subheadline).buttonStyle(.borderless)
          }
        }.frame(minHeight: 44).accessibilityIdentifier("search-notice")
      }
    case "more":
      Button("Show more (\(row.count ?? 0))") { send("more", "") }
        .frame(maxWidth: .infinity, minHeight: 44).buttonStyle(.borderless)
    case "blank":
      ContentUnavailableView {
        Label(page.blank, systemImage: page.blank == "No matches" ? "magnifyingglass" : "folder")
      } actions: {
        if hasFilter {
          Button("Show all types") { send("filter", page.filters.first ?? "") }
        } else if (isSearch || picking) && !page.term.isEmpty {
          Button("Clear search") { query = "" }
        }
      }
    case "grid":
      HStack(alignment: .top, spacing: 12) {
        if let doc = row.item { card(doc, grid: true) }
        if let doc = row.other { card(doc, grid: true) }
        else if !page.single { Color.clear.frame(maxWidth: .infinity, maxHeight: 1) }
      }.fixedSize(horizontal: false, vertical: true)
    default:
      if let doc = row.item { card(doc, grid: false) }
    }
  }

  private func card(_ doc: VaultPage.Document, grid: Bool) -> some View {
    VaultCard(doc: doc, grid: grid, folder: page.folder, isSearch: isSearch,
              inPlace: !page.folder.isEmpty || (tab == .browse && isRoot && !picking), send: send)
  }
}
