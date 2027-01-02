import SwiftUI

// The colors of a comment in Baalda, for light and dark.
private enum CommentColor {
  static let paper = tone(UIColor(red: 1, green: 0.945, blue: 0.78, alpha: 1), UIColor(red: 0.941, green: 0.706, blue: 0.161, alpha: 0.18))
  static let text = tone(UIColor(red: 0.353, green: 0.278, blue: 0.047, alpha: 1), UIColor(red: 0.953, green: 0.863, blue: 0.612, alpha: 1))
  static let author = tone(UIColor(red: 0.541, green: 0.353, blue: 0, alpha: 1), UIColor(red: 0.949, green: 0.769, blue: 0.361, alpha: 1))

  private static func tone(_ light: UIColor, _ dark: UIColor) -> Color {
    Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? dark : light })
  }
}

// The color of ==text== in Baalda.
private let highlight = Color(uiColor: UIColor { UIColor(red: 1, green: 0.816, blue: 0, alpha: $0.userInterfaceStyle == .dark ? 0.3 : 0.4) })

struct NoteBody: SwiftUI.View {
  let blocks: [NoteBlock]
  let page: NotePage
  let send: VaultAction
  let visibility: (Int, Int, Bool) -> Void
  @ScaledMetric private var scale: CGFloat = 1
  // The HTML boxes that show their code, each with that code. An index can belong to another box after the note changes.
  @State private var code: [Int: String] = [:]
  var size: CGFloat { page.fontSize * scale }

  var body: some SwiftUI.View {
    let coded = Set(code.filter { blocks.indices.contains($0.key) && blocks[$0.key].text == $0.value }.keys)
    LazyVStack(alignment: .leading, spacing: 0) {
      ForEach(blocks.indices.filter { blocks[$0].box == $0 || !coded.contains(blocks[$0].box ?? -1) }, id: \.self) { index in
        if let box = blocks[index].box { part(index, of: box, coded: coded.contains(box)) }
        else {
          block(blocks[index], index: index)
            // A quote has a bar on its left, whatever it holds.
            .modifier(quote(around: index, next: index + 1))
        }
      }
    }
    .scrollTargetLayout()
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 20)
    .padding(.top, 10)
  }

  // One block of an HTML box: its header, or its code, or a part of what is drawn from that code.
  @ViewBuilder private func part(_ index: Int, of box: Int, coded: Bool) -> some SwiftUI.View {
    let head = blocks[box], text = head.text ?? ""
    let end = coded ? blocks[index...].firstIndex { $0.box != box } ?? blocks.count : index + 1
    let last = coded || !blocks.indices.contains(end) || blocks[end].box != box
    Group {
      if coded {
        NoteCode(text: text, lang: head.lang, runs: head.runs, size: size) { code[box] = nil }
      } else if index == box {
        CodeHeader(lang: head.lang ?? "", size: size) {
          CodeSwitch(on: false, size: size) { code[box] = text }
        }
        .modifier(BoxFrame(first: true, last: last))
      } else {
        block(blocks[index], index: index)
          .modifier(QuoteFrame(block: blocks[index], previous: nil, next: nil, spacing: last ? 0 : spacing(blocks[index], blocks[end])))
          .padding(.horizontal, 14).padding(.bottom, last ? 14 : 0)
          .modifier(BoxFrame(first: false, last: last))
      }
    }
    // In a list, the box starts where the text of the item starts.
    .padding(.leading, head.depth.map { (CGFloat($0 - 1) * 1.2 + 1.4) * size } ?? 0)
    .modifier(quote(around: index, next: end, joined: !last))
  }

  // The block that stands in the note itself: for a part of an HTML box, the box.
  private func outer(_ index: Int) -> NoteBlock? {
    guard blocks.indices.contains(index) else { return nil }
    return blocks[blocks[index].box ?? index]
  }

  private func quote(around index: Int, next: Int, joined: Bool = false) -> QuoteFrame {
    let item = outer(index)!
    return QuoteFrame(block: item, previous: outer(index - 1), next: outer(next), spacing: joined ? 0 : spacing(item, outer(next)))
  }

  // Keep items of one list together.
  private func spacing(_ item: NoteBlock, _ next: NoteBlock?) -> CGFloat {
    // Parts of one source text continue on the next line.
    if item.kind == "source" { return size * 0.25 }
    if item.heading != nil { return size * 0.5 }
    if item.title == true, next?.callout == item.callout, next?.title != true { return size * 0.5 }
    if item.depth != nil, next?.depth != nil { return size * 0.42 }
    return next?.heading != nil ? size * 1.5 : size * 0.95
  }

  @ViewBuilder private func block(_ item: NoteBlock, index: Int) -> some SwiftUI.View {
    let indent = CGFloat(max(0, (item.depth ?? 1) - 1)) * size * 1.2
    switch item.kind {
    // Inside a quote the rule has height, so the bar of the quote shows beside it.
    case "rule": Divider().padding(.vertical, item.quote == true ? size * 0.4 : 0)
    case "code":
      HStack(alignment: .top, spacing: size * 0.5) {
        // In a list, code starts where the text of the item starts.
        if let marker = item.marker {
          Text(marker).font(.system(size: size)).foregroundStyle(.secondary).monospacedDigit()
            .frame(minWidth: size * 0.9, alignment: .trailing)
            // Puts the number on the first line of the code.
            .padding(.top, 14 - size * 0.12)
        } else if item.depth != nil {
          Color.clear.frame(width: size * 0.9, height: 1)
        }
        let code = NoteCode(text: item.text ?? "", lang: item.lang, runs: item.runs, size: size)
        if item.diagram == true { NoteDiagram(source: item.text ?? "", size: size) { code } }
        else { code }
      }
      .padding(.leading, indent)
    case "source":
      Text(item.text ?? "")
        .font(.system(size: size * 0.84, design: .monospaced))
        .lineSpacing(size * 0.25)
        .textSelection(.enabled)
    case "caption":
      Text(item.text ?? "").font(.footnote).foregroundStyle(.secondary).textSelection(.enabled)
    case "link":
      let mark = page.link(item.target)
      // Without a connection this document cannot open.
      let closed = page.info.offline && mark == .unsaved
      Button { send("link", String(item.target ?? -1)) } label: {
        HStack(spacing: 12) {
          if let marker = item.marker, marker != "•" { Text(marker).foregroundStyle(.secondary) }
          Image(systemName: item.pdf == true ? "doc.richtext" : "link")
            .foregroundStyle(closed ? AnyShapeStyle(.secondary) : AnyShapeStyle(.tint))
          Text(item.text ?? "").font(.system(size: size * 0.94, weight: .medium)).multilineTextAlignment(.leading)
            .foregroundStyle(closed ? .secondary : .primary)
          Spacer(minLength: 0)
          if let copy = mark?.copy { copy.font(.footnote).accessibilityLabel(copy.label) }
          else if let mark { Text("Not saved").font(.footnote).foregroundStyle(.secondary).accessibilityLabel(mark.label) }
          if !closed { Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary) }
        }
        .padding(.horizontal, 14).frame(minHeight: 50)
        .background(.fill.tertiary, in: .rect(cornerRadius: 12))
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain).accessibilityAddTraits(.isLink).padding(.leading, indent)
    case "image":
      picture(item.target ?? -1, caption: item.text ?? "", link: item.link, web: item.web, height: 520)
    case "table": if let data = item.rows { table(data, index: index) }
    default:
      let level = item.heading
      let fontSize = size * (level == 1 ? 1.5 : level == 2 ? 1.28 : level != nil ? 1.12 : 1)
      HStack(alignment: .firstTextBaseline, spacing: size * 0.5) {
        // A box replaces a bullet. A numbered task keeps its number.
        if let marker = item.marker, item.checked == nil || marker != "•" {
          Text(marker).font(.system(size: fontSize)).foregroundStyle(.secondary).monospacedDigit()
            .frame(minWidth: size * 0.9, alignment: .trailing)
        }
        if let checked = item.checked {
          // The text speaks the state, so VoiceOver stops once for each task. A task without text has only the box.
          Image(systemName: checked ? "checkmark.square.fill" : "square")
            .font(.system(size: fontSize)).foregroundStyle(checked ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
            .accessibilityLabel(checked ? "Completed" : "Not completed")
            .accessibilityHidden(item.runs?.isEmpty == false)
        } else if item.marker == nil, item.depth != nil {
          Color.clear.frame(width: size * 0.9, height: 1)
        }
        if item.title == true, let callout = item.callout {
          Image(systemName: callout.symbol).font(.system(size: fontSize)).foregroundStyle(callout.color)
            .accessibilityLabel(callout.label)
        }
        words(item.runs ?? [], size: fontSize, weight: level != nil ? .bold : item.title == true ? .semibold : .regular)
          .lineSpacing(fontSize * (level != nil ? 0.12 : 0.36))
          .textSelection(.enabled)
          .foregroundStyle(item.quote == true && item.callout == nil ? .secondary : .primary)
          .accessibilityAddTraits(level != nil ? .isHeader : [])
          .accessibilityValue([item.checked.map { $0 ? "Completed" : "Not completed" }, closed(item.runs ?? [])]
            .compactMap { $0 }.joined(separator: ". "))
      }
      .padding(.leading, indent)
    }
  }

  // An image inside a link opens the link. Any other image opens larger.
  func picture(_ index: Int, caption: String, link: Int?, web: Int?, height: CGFloat) -> some SwiftUI.View {
    NoteImage(file: page.images.indices.contains(index) ? page.images[index] : nil, caption: caption,
              linked: link != nil || web != nil, mark: page.link(link), offline: page.info.offline, height: height,
              load: { send("load", String(index)) }, retry: { send("reload", String(index)) },
              open: {
                if let web { send("web", String(web)) }
                else if let link { send("link", String(link)) }
                else { send("image", "\(index)\n\(caption)") }
              })
  }

  // The text of a paragraph, with a mark after each link that has one.
  func words(_ runs: [NoteBlock.Run], size: CGFloat, weight: Font.Weight) -> Text {
    guard runs.contains(where: { symbol($0.link) != nil }) else { return Text(styled(runs, size: size, weight: weight)) }
    var parts = LocalizedStringKey.StringInterpolation(literalCapacity: 0, interpolationCount: 8)
    var from = 0
    for (index, run) in runs.enumerated() {
      // One link can have several styles. Its mark comes after the last one.
      guard let symbol = symbol(run.link), index + 1 == runs.count || runs[index + 1].link != run.link else { continue }
      parts.appendInterpolation(Text(styled(Array(runs[from...index]), size: size, weight: weight)))
      // The space does not break, so the mark stays on the line of its link.
      parts.appendInterpolation(Text(verbatim: "\u{00A0}").font(.system(size: size * 0.6)))
      parts.appendInterpolation(symbol.font(.system(size: size * 0.72)))
      from = index + 1
    }
    if from < runs.count { parts.appendInterpolation(Text(styled(Array(runs[from...]), size: size, weight: weight))) }
    return Text(LocalizedStringKey(stringInterpolation: parts))
  }

  // Offline the gray link says enough, and a cloud would claim that the document is on the server.
  private func symbol(_ link: Int?) -> Text? {
    guard let mark = page.link(link) else { return nil }
    switch mark {
    case .saved: return Text(Image(systemName: "arrow.down.circle.fill")).foregroundStyle(.secondary).accessibilityLabel(mark.label)
    case .partial: return Text(Image(systemName: "exclamationmark.triangle.fill")).foregroundStyle(.orange).accessibilityLabel(mark.label)
    case .unsaved:
      return page.info.offline ? nil : Text(Image(systemName: "icloud")).foregroundStyle(.secondary).accessibilityLabel(mark.label)
    }
  }

  private func away(_ run: NoteBlock.Run) -> Bool {
    page.info.offline && (run.missing == true || page.link(run.link) == .unsaved)
  }

  // VoiceOver cannot see that a link is gray.
  func closed(_ runs: [NoteBlock.Run]) -> String? {
    let names = runs.filter(away).map(\.text)
    return names.isEmpty ? nil : LinkMark.unsaved.label + ": " + names.joined(separator: ", ")
  }

  func styled(_ runs: [NoteBlock.Run], size: CGFloat, weight: Font.Weight) -> AttributedString {
    var result = AttributedString()
    for run in runs {
      var part = AttributedString(run.text)
      var font = Font.system(size: run.code == true ? size * 0.88 : size,
                             weight: run.bold == true ? .bold : run.comment == true ? .regular : weight,
                             design: run.code == true ? .monospaced : .default)
      if run.italic == true { font = font.italic() }
      part.font = font
      if run.mark == true { part.backgroundColor = highlight }
      // The number of a footnote sits above the line, like x².
      if run.note == true || run.sup == true { part.font = .system(size: size * 0.7); part.baselineOffset = size * 0.35 }
      if run.sub == true { part.font = .system(size: size * 0.7); part.baselineOffset = -size * 0.15 }
      if run.underline == true { part.underlineStyle = .single }
      if run.code == true { part.backgroundColor = Color(uiColor: .tertiarySystemFill) }
      if run.comment == true {
        part.backgroundColor = CommentColor.paper
        part.foregroundColor = run.bold == true ? CommentColor.author : CommentColor.text
      }
      if run.strike == true { part.strikethroughStyle = .single }
      // A link to a note that is not in this vault.
      if run.missing == true { part.foregroundColor = .secondary }
      if let web = run.web {
        part.link = URL(string: "reader-web://\(web)")
        part.underlineStyle = .single
      } else if away(run) {
        // Not on this phone, or not in the vault: offline they look the same. A tap says so.
        part.link = URL(string: "reader-link://\(run.link.map(String.init) ?? "missing")")
        part.foregroundColor = .secondary
      } else if let link = run.link {
        part.link = URL(string: "reader-link://\(link)")
        part.underlineStyle = .single
      }
      result += part
    }
    return result
  }
}
