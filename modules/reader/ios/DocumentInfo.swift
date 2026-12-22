import SwiftUI

// Where an open document is stored and how current it is. The title bar and the menu show the same values.
struct DocumentInfo: Decodable, Equatable {
  let path, facts: String
  let checked: String?
  let offline, saved: Bool

  init?(_ json: String) {
    guard let value = try? JSONDecoder().decode(Self.self, from: Data(json.utf8)) else { return nil }
    self = value
  }

  var status: Text { Self.line(facts, checked) }
  var spokenStatus: String { Self.spoken(facts, checked) }

  static func line(_ text: String, _ checked: String?) -> Text {
    guard let checked else { return Text(text) }
    return Text("\(text) · \(Image(systemName: "checkmark.arrow.trianglehead.counterclockwise")) \(checked)")
  }
  static func spoken(_ text: String, _ checked: String?) -> String {
    checked.map { text + ", checked " + $0 } ?? text
  }
}

enum Clipboard {
  // Returns true so a view can set its "copied" state in the same statement.
  @MainActor static func copy(_ text: String) -> Bool {
    UIPasteboard.general.string = text
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    UIAccessibility.post(notification: .announcement, argument: "Copied")
    return true
  }
}

// The title bar cuts long names. This shows them in full.
struct DocumentPopover: View {
  let title: String
  let info: DocumentInfo
  @State private var copied = false

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title).font(.headline)
      HStack(alignment: .top, spacing: 8) {
        Text(info.path).font(.subheadline).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
        Button { copied = Clipboard.copy(info.path) } label: {
          Image(systemName: copied ? "checkmark" : "doc.on.doc")
            .font(.subheadline.weight(.medium))
            .contentTransition(.symbolEffect(.replace))
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.tint)
        // Keeps the wide touch area without moving the text lines apart.
        .padding(.vertical, -12).padding(.trailing, -12)
        .accessibilityLabel(copied ? "Copied" : "Copy path")
      }
      // Glass over a bright page makes a lighter color too faint.
      info.status.font(.footnote).accessibilityLabel(info.spokenStatus)
    }
    .multilineTextAlignment(.leading)
    .fixedSize(horizontal: false, vertical: true)
    .frame(width: 290, alignment: .leading)
    .padding(18)
    // A long path at the largest sizes would be taller than the screen.
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    .presentationCompactAdaptation(.popover)
  }
}
