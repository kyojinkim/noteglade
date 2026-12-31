import SwiftUI

// The colors of code. Each has enough contrast on the box of the code, also inside a callout.
enum CodeColor: String {
  case keyword, string, number, comment, name, attr, added, removed

  var text: Color {
    switch self {
    case .keyword: Self.tone(0x9B2393, 0xFF7AB2)
    case .string: Self.tone(0xB3261E, 0xFF8A80)
    case .number: Self.tone(0x1C3FCF, 0xD9C97C)
    case .comment: Self.tone(0x55606B, 0xA2ACB7)
    case .name: Self.tone(0x245F8F, 0x7CC7FF)
    case .attr: Self.tone(0x6B4A00, 0xE5B86B)
    case .added: Self.tone(0x14603A, 0x7EE0A6)
    case .removed: Self.tone(0xA3180F, 0xFF9C94)
    }
  }

  // The changed lines of a diff.
  var paper: Color? {
    switch self {
    case .added: .green.opacity(0.16)
    case .removed: .red.opacity(0.14)
    default: nil
    }
  }

  private static func tone(_ light: Int, _ dark: Int) -> Color {
    func color(_ value: Int) -> UIColor {
      UIColor(red: CGFloat(value >> 16) / 255, green: CGFloat(value >> 8 & 255) / 255, blue: CGFloat(value & 255) / 255, alpha: 1)
    }
    return Color(uiColor: UIColor { color($0.userInterfaceStyle == .dark ? dark : light) })
  }
}

// Code scrolls sideways below its language and its copy button. Without a language the button is beside it.
struct NoteCode: SwiftUI.View {
  let text: String
  // As the note has it.
  let lang: String?
  // The same text in parts, each with its color.
  let runs: [NoteBlock.Run]?
  let size: CGFloat

  var body: some SwiftUI.View {
    Group {
      if let lang {
        VStack(alignment: .leading, spacing: 0) {
          HStack(spacing: 0) {
            Text(lang)
              .font(.system(size: size * 0.76, weight: .medium)).foregroundStyle(.secondary).lineLimit(1)
              .padding(.leading, 14)
            Spacer(minLength: 8)
            if !text.isEmpty { CopyCode(text: text, size: size) }
          }
          .frame(minHeight: 44)
          code(top: 0, trailing: 14)
        }
      } else {
        HStack(alignment: .top, spacing: 0) {
          code(top: 14, trailing: 4)
          if !text.isEmpty { CopyCode(text: text, size: size) }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(.fill.tertiary, in: .rect(cornerRadius: 12))
  }

  private func code(top: CGFloat, trailing: CGFloat) -> some SwiftUI.View {
    ScrollView(.horizontal, showsIndicators: false) {
      Text(colored)
        .font(.system(size: size * 0.84, design: .monospaced))
        .textSelection(.enabled)
        .padding(.top, top).padding(.bottom, 14).padding(.leading, 14).padding(.trailing, trailing)
    }
    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
  }

  private var colored: AttributedString {
    guard let runs, !runs.isEmpty else { return AttributedString(text) }
    return runs.reduce(into: AttributedString()) { result, run in
      var part = AttributedString(run.text)
      if let color = run.color.flatMap(CodeColor.init) {
        part.foregroundColor = color.text
        if let paper = color.paper { part.backgroundColor = paper }
      }
      result += part
    }
  }
}

struct CopyCode: SwiftUI.View {
  let text: String
  let size: CGFloat
  @State private var copies = 0
  @State private var copied = false

  static func copy(_ text: String) { UIPasteboard.general.string = text }

  var body: some SwiftUI.View {
    Button {
      Self.copy(text)
      copied = true
      copies += 1
      AccessibilityNotification.Announcement("Copied").post()
    } label: {
      Image(systemName: copied ? "checkmark" : "doc.on.doc")
        .font(.system(size: min(22, size * 0.82), weight: .medium))
        .foregroundStyle(copied ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
        .contentTransition(.symbolEffect(.replace))
        // Beside the first line, also when the text is large.
        .frame(width: 44, height: max(44, size + 28))
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Copy code")
    .task(id: copies) {
      guard copied else { return }
      try? await Task.sleep(for: .seconds(1.5))
      if !Task.isCancelled { copied = false }
    }
    // The same row can get another text.
    .onChange(of: text) { copied = false }
  }
}
