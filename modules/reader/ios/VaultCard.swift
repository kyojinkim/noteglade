import SwiftUI

// One look for file types in Browse, Gallery, Search and Saved.
enum FileStyle {
  static func color(_ symbol: String) -> Color {
    switch symbol {
    case "chevron.left.forwardslash.chevron.right": .teal
    case "photo": .purple
    case "doc.richtext": .red
    default: .blue
    }
  }
}

struct FileTile: View {
  let symbol: String
  var body: some View {
    let color = FileStyle.color(symbol)
    Image(systemName: symbol)
      .font(.system(size: 13, weight: .semibold))
      .foregroundStyle(color)
      .frame(width: 28, height: 28)
      .background(color.opacity(0.18), in: .rect(cornerRadius: 7))
      .accessibilityHidden(true)
  }
}

struct VaultCard: View {
  let doc: VaultPage.Document
  let grid: Bool
  let folder: String
  let isSearch: Bool
  // The list already names the folder of this document.
  let inPlace: Bool
  let send: VaultAction

  private var spoken: String {
    [doc.name, doc.type, inPlace ? nil : place, date?.formatted(date: .abbreviated, time: .omitted), mark?.label]
      .compactMap { $0 }.joined(separator: ", ")
  }
  private var place: String { doc.folder.isEmpty ? "Vault root" : doc.folder }
  private var date: Date? { doc.updatedAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
  private var mark: SavedMark? { doc.saved.flatMap { SavedMark(rawValue: $0) } }

  var body: some View {
    if grid {
      open(tile).contextMenu { folderButton }
    } else {
      open(row).contextMenu { folderButton }
        .swipeActions(allowsFullSwipe: false) { folderButton.tint(.blue) }
    }
  }

  private func open(_ label: some View) -> some View {
    Button { send("open", doc.id) } label: { label.contentShape(Rectangle()) }
      .buttonStyle(.plain).accessibilityIdentifier("open-" + doc.id)
  }

  // Search results come from many folders.
  @ViewBuilder private var folderButton: some View {
    if isSearch && !doc.folder.isEmpty {
      Button { send("folder", doc.folder) } label: { Label("Open folder", systemImage: "folder") }
    }
  }

  private var row: some View {
    HStack(spacing: 12) {
      if let image {
        Image(uiImage: image).resizable().scaledToFill().frame(width: 28, height: 28)
          .clipShape(.rect(cornerRadius: 7)).accessibilityHidden(true)
      } else { FileTile(symbol: doc.symbol) }
      VStack(alignment: .leading, spacing: 2) {
        Text(doc.name).lineLimit(2)
        if !inPlace {
          Text(place).font(.footnote).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
        }
      }
      Spacer(minLength: 8)
      if let mark { mark.font(.footnote) }
      if let date {
        Text(date.shortAge).font(.subheadline).foregroundStyle(.secondary).fixedSize()
      }
    }
    .frame(minHeight: 44)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(spoken)
  }

  // The name belongs to the card, so a document that was never opened still
  // fills it. Opened documents add their text or thumbnail.
  private var tile: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let image {
        Color.clear.frame(height: 64).overlay(alignment: doc.type == "PDF" ? .top : .center) { Image(uiImage: image).resizable().scaledToFill() }
          .clipShape(.rect(cornerRadius: 9))
          // A thumbnail replaces the line that carries the mark on the other cards.
          .overlay(alignment: .topTrailing) {
            if let mark {
              mark.onPhoto.font(.caption2.weight(.bold)).frame(width: 20, height: 20)
                .background(.black.opacity(0.45), in: .circle).padding(5)
            }
          }
          .accessibilityHidden(true)
      } else {
        HStack(spacing: 8) {
          FileTile(symbol: doc.symbol)
          Text(doc.type).font(.footnote).foregroundStyle(.secondary)
          Spacer(minLength: 0)
          if let mark { mark.font(.caption) }
          if let date { Text(date.shortAge).font(.footnote).foregroundStyle(.secondary).lineLimit(1) }
        }
        if doc.type == "Note", let preview = doc.preview {
          Text(preview).font(.caption).foregroundStyle(.secondary).lineLimit(3)
            .padding(.top, 8).accessibilityHidden(true)
        }
      }
      Spacer(minLength: 10)
      Text(doc.name).font(.subheadline.weight(.semibold)).lineLimit(2)
      if !inPlace {
        Text(place).font(.caption).foregroundStyle(.secondary)
          .lineLimit(1).truncationMode(.head).padding(.top, 2)
      }
    }
    .multilineTextAlignment(.leading)
    .padding(12)
    .frame(maxWidth: .infinity, minHeight: 112, maxHeight: .infinity, alignment: .leading)
    .background(Color(uiColor: .secondarySystemBackground), in: .rect(cornerRadius: 16))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(spoken)
  }

  private var image: UIImage? {
    guard doc.type == "Image" || doc.type == "PDF", let preview = doc.preview,
          let bytes = Data(base64Encoded: preview) else { return nil }
    return UIImage(data: bytes)
  }
}

// Marks a document that has a copy on this phone.
enum SavedMark: String, View {
  case saved, partial

  var label: String { self == .saved ? "Saved offline" : "Partially saved" }

  var body: some View {
    switch self {
    case .saved: Image(systemName: "arrow.down.circle.fill").foregroundStyle(.secondary)
    case .partial: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
    }
  }

  // On a thumbnail the dark disc is the background, so the symbol has no fill of its own.
  var onPhoto: some View {
    Image(systemName: self == .saved ? "arrow.down" : "exclamationmark.triangle.fill")
      .foregroundStyle(self == .saved ? Color.white : Color.orange)
  }
}

// A quiet title keeps the rows in front.
struct SectionTitle<Detail: View>: View {
  let text: String
  @ViewBuilder var detail: () -> Detail
  var body: some View {
    HStack {
      Text(text).accessibilityAddTraits(.isHeader)
      Spacer(minLength: 8)
      detail()
    }
    .font(.subheadline).foregroundStyle(.secondary)
    .frame(minHeight: 40).contentShape(Rectangle())
  }
}

extension Date {
  // "3h" and "4d" for this week, then a short date.
  var shortAge: String {
    let seconds = -timeIntervalSinceNow
    if seconds >= 0 {
      if seconds < 3600 { return "\(max(1, Int(seconds / 60)))m" }
      if seconds < 86_400 { return "\(Int(seconds / 3600))h" }
      if seconds < 7 * 86_400 { return "\(Int(seconds / 86_400))d" }
    }
    let sameYear = Calendar.current.isDate(self, equalTo: .now, toGranularity: .year)
    return formatted(sameYear ? .dateTime.month(.abbreviated).day() : .dateTime.year().month(.abbreviated))
  }
}
