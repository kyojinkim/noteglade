import SwiftUI

// The kinds of a callout, with the symbol and the color of each.
enum Callout: String, Decodable {
  case note, tip, warning, danger, quote

  // A kind of a later version is drawn as a note.
  init(from decoder: Decoder) throws {
    self = Callout(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .note
  }

  var label: String { rawValue.capitalized }
  var symbol: String {
    switch self {
    case .note: "info.circle.fill"
    case .tip: "lightbulb.fill"
    case .warning: "exclamationmark.triangle.fill"
    case .danger: "exclamationmark.octagon.fill"
    case .quote: "quote.opening"
    }
  }
  var color: Color {
    switch self {
    case .note: .accentColor
    case .tip: .green
    case .warning: .orange
    case .danger: .red
    case .quote: .secondary
    }
  }
}

// The bar of a quote beside one of its blocks. A callout also has a color behind it, without a gap between its blocks.
struct QuoteFrame: ViewModifier {
  let block: NoteBlock
  let previous, next: NoteBlock?
  // The space between this block and the next one.
  let spacing: CGFloat

  func body(content: Content) -> some SwiftUI.View {
    if let callout = block.callout {
      let first = !joined(previous, block), last = !joined(block, next)
      content
        .padding(.leading, 16).padding(.trailing, 12)
        .padding(.top, first ? 12 : 0).padding(.bottom, last ? 12 : spacing)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(callout.color.opacity(0.1))
        .overlay(alignment: .leading) { Rectangle().fill(callout.color).frame(width: 3) }
        .clipShape(.rect(topLeadingRadius: first ? 6 : 0, bottomLeadingRadius: last ? 6 : 0,
                         bottomTrailingRadius: last ? 6 : 0, topTrailingRadius: first ? 6 : 0))
        .padding(.bottom, last ? spacing : 0)
    } else if block.quote == true {
      content.padding(.leading, 16)
        .overlay(alignment: .leading) { Capsule().fill(.tint).frame(width: 3) }
        .padding(.bottom, spacing)
    } else {
      content.padding(.bottom, spacing)
    }
  }

  private func joined(_ above: NoteBlock?, _ below: NoteBlock?) -> Bool {
    above?.callout != nil && above?.callout == below?.callout && below?.title != true
  }
}
