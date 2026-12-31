import SwiftUI

struct TableRowID: Hashable { let block, row: Int }

extension NoteBody {
  func table(_ data: NoteBlock.Table, index: Int) -> some SwiftUI.View {
    let rows = data.values
    // A column with marks needs room for one beside its text.
    let widths = data.columns.map { column in
      column.width(at: size * 0.9) + (column.links.contains { page.link($0) != nil } ? size : 0)
    }
    let total = widths.reduce(0, +) + CGFloat(max(0, widths.count - 1)) * 18
    return LazyVStack(alignment: .leading, spacing: 0) {
      ForEach(rows.indices.map { TableRowID(block: index, row: $0) }, id: \.self) { key in
        let row = key.row
        HStack(alignment: .top, spacing: 18) {
          ForEach(rows[row].indices, id: \.self) { cell in
            let parts = pieces(rows[row][cell])
            VStack(alignment: .leading, spacing: 8) {
              ForEach(parts.indices, id: \.self) { part in
                if let run = parts[part].first, let image = run.image {
                  // The table scrolls sideways, so the image needs a width of its own.
                  picture(image, caption: run.text, link: run.link, web: run.web, height: 180).frame(width: 200)
                } else {
                  words(parts[part], size: size * 0.9, weight: row == 0 ? .semibold : .regular)
                    .textSelection(.enabled)
                    .accessibilityValue(closed(parts[part]) ?? "")
                }
              }
            }
            .frame(width: widths[cell], alignment: .leading)
          }
        }
        .onScrollVisibilityChange(threshold: 0.01) { visibility(index, row, $0) }
        .onDisappear { visibility(index, row, false) }
        .frame(width: total, alignment: .leading)
        .padding(.vertical, 10)
        .overlay(alignment: .bottom) { if row < rows.count - 1 { Divider() } }
      }
    }
    .frame(width: total)
    .padding(.horizontal, 14)
    .padding(.vertical, 4)
    .modifier(TablePan(contentWidth: total + 28))
    .background(.fill.quaternary, in: .rect(cornerRadius: 12))
  }

  // The text and the images of a table cell, in order. Space between two images is not a line of text.
  private func pieces(_ runs: [NoteBlock.Run]) -> [[NoteBlock.Run]] {
    guard runs.contains(where: { $0.image != nil }) else { return [runs] }
    var parts: [[NoteBlock.Run]] = []
    var text: [NoteBlock.Run] = []
    func flush() {
      if text.contains(where: { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) { parts.append(text) }
      text = []
    }
    for run in runs {
      if run.image == nil { text.append(run) } else { flush(); parts.append([run]) }
    }
    flush()
    return parts
  }
}
