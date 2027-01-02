import SwiftUI

// Drawn once for each appearance, so a diagram that scrolls back keeps its height.
@MainActor
private enum Diagrams {
  enum Outcome { case drawn(Diagram), failed }
  private final class Entry { let outcome: Outcome; init(_ outcome: Outcome) { self.outcome = outcome } }

  private static let cache: NSCache<NSString, Entry> = {
    let cache = NSCache<NSString, Entry>()
    cache.countLimit = 60
    return cache
  }()
  private static let renderer = DiagramRenderer(plugins: { script("plugins") }, library: { script("mermaid.min") })

  private static func script(_ name: String) -> String? {
    guard let folder = Bundle.main.url(forResource: "ReaderDiagrams", withExtension: "bundle"),
          let file = Bundle(url: folder)?.url(forResource: name, withExtension: "js") else { return nil }
    return try? String(contentsOf: file, encoding: .utf8)
  }

  private static func key(_ source: String, _ dark: Bool) -> NSString { (dark ? "dark\n" : "light\n") + source as NSString }

  static func known(_ source: String, dark: Bool) -> Outcome? { cache.object(forKey: key(source, dark))?.outcome }

  // Nil when the row left the screen first.
  static func draw(_ source: String, dark: Bool) async -> Outcome? {
    if let outcome = known(source, dark: dark) { return outcome }
    do {
      let outcome = Outcome.drawn(try await renderer.draw(source, dark: dark))
      cache.setObject(Entry(outcome), forKey: key(source, dark))
      return outcome
    } catch {
      if Task.isCancelled { return nil }
      // Another try can help when the web view closed, but not when the text is wrong or takes too long.
      if error as? DiagramFailure != .unavailable { cache.setObject(Entry(.failed), forKey: key(source, dark)) }
      return .failed
    }
  }
}

// LazyVStack can recreate a cached diagram above the viewport. Report its final
// height on the first layout pass so the text below it stays under the finger.
private struct DiagramLayout: Layout {
  let drawing: CGSize
  let size: CGFloat

  func fit(_ width: CGFloat) -> (drawing: CGSize, top: CGFloat) {
    // The letters of Mermaid have 16 points. They become a little smaller than the text of the note,
    // and smaller again to fit the width, but a very wide diagram scrolls instead.
    let natural = size * 0.9 / 16
    let room = max(0, width - 28)
    let scale = min(natural, max(natural * 0.65, room / drawing.width))
    let fitted = CGSize(width: drawing.width * scale, height: drawing.height * scale)
    // A diagram that reaches the corner starts below the button.
    let top: CGFloat = width - fitted.width < 104 ? 48 : 14
    return (fitted, top)
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? (drawing.width * size * 0.9 / 16 + 28)
    let (fitted, top) = fit(width)
    return CGSize(width: width, height: top + fitted.height + 14)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews.first?.place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(bounds.size))
  }
}

// The diagram of a code block. Its code takes its place when Mermaid cannot draw it.
struct NoteDiagram<Code: SwiftUI.View>: SwiftUI.View {
  let source: String
  let size: CGFloat
  @ViewBuilder let code: () -> Code
  @Environment(\.colorScheme) private var scheme
  @State private var place = DiagramPlace<Diagrams.Outcome>()
  @State private var enlarged = false

  private var wanted: DiagramPlace<Diagrams.Outcome>.Wanted { .init(source: source, dark: scheme == .dark) }

  var body: some SwiftUI.View {
    Group {
      // The diagram in the other appearance stays until the new one is drawn, so the enlarged one stays open.
      switch place[wanted] ?? Diagrams.known(source, dark: wanted.dark) ?? place[wanted.other] {
      case .drawn(let diagram): picture(diagram)
      case .failed:
        VStack(alignment: .leading, spacing: 8) {
          code()
          Text("This diagram couldn’t be drawn.").font(.footnote).foregroundStyle(.secondary)
        }
        // The enlarged diagram went with it, and does not open again by itself.
        .onAppear { enlarged = false }
      case nil:
        RoundedRectangle(cornerRadius: 12).fill(.fill.quaternary).frame(height: 200)
          .overlay { ProgressView().accessibilityLabel("Drawing the diagram") }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    // The same row can get another text.
    .task(id: wanted) { await place.fill(wanted) { await Diagrams.draw($0.source, dark: $0.dark) } }
  }

  private func picture(_ diagram: Diagram) -> some SwiftUI.View {
    let layout = DiagramLayout(drawing: diagram.size, size: size)
    return layout {
      GeometryReader { geometry in
        let width = geometry.size.width
        let (fitted, top) = layout.fit(width)
        picture(diagram, width: width, fitted: fitted, top: top)
      }
    }
  }

  private func picture(_ diagram: Diagram, width: CGFloat, fitted: CGSize, top: CGFloat) -> some SwiftUI.View {
    let label = ["Diagram", diagram.title].compactMap { $0 }.joined(separator: ", ")
    return ScrollView(.horizontal, showsIndicators: false) {
      DiagramDrawing(page: diagram.page).frame(width: fitted.width, height: fitted.height)
        .padding([.horizontal, .bottom], 14).padding(.top, top)
        .frame(minWidth: width)
        .accessibilityElement()
        .accessibilityLabel(label)
        .accessibilityAddTraits(.isImage)
    }
    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    .background(.fill.quaternary, in: .rect(cornerRadius: 12))
    .clipShape(.rect(cornerRadius: 12))
    // Only this button enlarges. A tap on the diagram itself is often a scroll that did not move.
    .overlay(alignment: .topTrailing) {
      Button { enlarged = true } label: {
        Image(systemName: "arrow.up.left.and.arrow.down.right")
          .font(.system(size: 13, weight: .semibold)).foregroundStyle(.secondary)
          .frame(width: 30, height: 30).background(.regularMaterial, in: .circle)
          .frame(width: 44, height: 44).contentShape(Rectangle())
      }
      .buttonStyle(.plain).accessibilityLabel("Enlarge diagram")
    }
    // A full screen cover would take the note out of the window, and its host would drop it.
    .sheet(isPresented: $enlarged) { DiagramViewer(source: source, diagram: diagram, label: label, code: code) }
  }
}

// Draws only the part that is on the screen, so a large diagram needs no large picture in memory.
private struct DiagramDrawing: UIViewRepresentable {
  let page: CGPDFPage

  func makeUIView(context: Context) -> DiagramTiles { DiagramTiles(zooms: false) }
  func updateUIView(_ view: DiagramTiles, context: Context) { view.show(page) }
}

private final class DiagramTiles: UIView {
  // Draws one page at one size, on other threads. A tiled layer forgets a change that comes while it draws,
  // so another page or size gets another layer.
  private final class Tiles: CATiledLayer {
    nonisolated(unsafe) var page: CGPDFPage?
    override class func fadeDuration() -> CFTimeInterval { 0 }

    override func draw(in context: CGContext) {
      guard let page else { return }
      let box = page.getBoxRect(.mediaBox)
      context.translateBy(x: 0, y: bounds.height)
      context.scaleBy(x: bounds.width / box.width, y: -bounds.height / box.height)
      context.drawPDFPage(page)
    }
  }
  private var page: CGPDFPage?
  private var tiles: Tiles?
  // For a diagram that is smaller or larger than its own size.
  private let zooms: Bool

  init(zooms: Bool) {
    self.zooms = zooms
    super.init(frame: .zero)
    isUserInteractionEnabled = false
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ page: CGPDFPage) {
    self.page = page
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let page, !bounds.isEmpty, tiles?.page !== page || tiles?.bounds.size != bounds.size else { return }
    let next = Tiles()
    next.page = page
    next.tileSize = CGSize(width: 1024, height: 1024)
    if zooms { (next.levelsOfDetail, next.levelsOfDetailBias) = (8, 3) }
    next.contentsScale = traitCollection.displayScale
    next.frame = bounds
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    tiles?.removeFromSuperlayer()
    layer.addSublayer(next)
    CATransaction.commit()
    next.setNeedsDisplay()
    tiles = next
  }
}

private struct DiagramViewer<Code: SwiftUI.View>: SwiftUI.View {
  let source: String
  let diagram: Diagram
  let label: String
  @ViewBuilder let code: () -> Code
  @State private var coded = false
  @State private var hint = false
  @State private var zoomed = false
  @AppStorage("diagramZoomHintSeen") private var hintSeen = false
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.accessibilityVoiceOverEnabled) private var spoken

  var body: some SwiftUI.View {
    NavigationStack {
      ZStack {
        // Stays below the code, so it keeps its zoom and its place. Another text starts again, another appearance does not.
        DiagramZoom(diagram: diagram) { zoomed = true; hint = false }.id(source)
          .ignoresSafeArea(edges: .bottom)
          .accessibilityLabel(label)
          .opacity(coded ? 0 : 1).allowsHitTesting(!coded).accessibilityHidden(coded)
        if coded { ScrollView { code().padding(16) } }
      }
      .overlay(alignment: .bottom) {
        if hint {
          Text("Pinch to zoom").font(.subheadline.weight(.medium))
            .padding(.horizontal, 16).padding(.vertical, 10)
            .glassEffect(.regular, in: Capsule())
            .padding(.bottom, 16)
            .allowsHitTesting(false).accessibilityHidden(true)
            .transition(.opacity)
        }
      }
      .animation(still ? nil : .easeInOut(duration: 0.25), value: hint)
      // The code ends the hint. Before the hint comes, it only waits for the diagram again.
      .task(id: coded) { if !coded { await teach() } }
      .navigationTitle(diagram.title ?? "Diagram")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } }
        ToolbarItem(placement: .principal) {
          Picker("View", selection: $coded) {
            Text("Diagram").tag(false)
            Text("Code").tag(true)
          }
          .pickerStyle(.segmented).frame(width: 200)
        }
      }
    }
  }

  // Once, when the first diagram is enlarged. Who zooms before that needs no hint.
  private func teach() async {
    guard !hintSeen, !spoken else { return }
    // The sheet is still coming up.
    try? await Task.sleep(for: .milliseconds(500))
    guard !Task.isCancelled else { return }
    hintSeen = true
    guard !zoomed else { return }
    hint = true
    try? await Task.sleep(for: .seconds(2))
    hint = false
  }
}

private struct DiagramZoom: UIViewRepresentable {
  let diagram: Diagram
  let zoomed: () -> Void

  func makeUIView(context: Context) -> DiagramScroll {
    let view = DiagramScroll(diagram)
    view.zoomed = zoomed
    return view
  }
  func updateUIView(_ view: DiagramScroll, context: Context) { view.show(diagram) }
}

// Starts with the whole diagram on the screen. The tiles are drawn again at each zoom, so lines stay sharp.
final class DiagramScroll: UIScrollView, UIScrollViewDelegate {
  // The one on the screen, so the host of the note can close it.
  private(set) static weak var shown: DiagramScroll?
  // The reader zooms, not the layout.
  var zoomed: (() -> Void)?
  private let tiles = DiagramTiles(zooms: true)
  private var natural = CGSize.zero
  private var last = (bounds: CGSize.zero, natural: CGSize.zero)

  init(_ diagram: Diagram) {
    super.init(frame: .zero)
    delegate = self
    showsHorizontalScrollIndicator = false
    showsVerticalScrollIndicator = false
    contentInsetAdjustmentBehavior = .never
    addSubview(tiles)
    show(diagram)
    let tap = UITapGestureRecognizer(target: self, action: #selector(toggle(_:)))
    tap.numberOfTapsRequired = 2
    addGestureRecognizer(tap)
  }

  required init?(coder: NSCoder) { fatalError() }

  // The same text can have another size each time that it is drawn. Its zoom and its place stay.
  func show(_ diagram: Diagram) {
    tiles.show(diagram.page)
    guard natural != diagram.size else { return }
    natural = diagram.size
    tiles.bounds.size = natural
    tiles.frame.origin = .zero
    contentSize = tiles.frame.size
    setNeedsLayout()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil { Self.shown = self }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if last != (bounds.size, natural), !bounds.isEmpty {
      let whole = zoomScale <= minimumZoomScale || last.bounds == .zero
      last = (bounds.size, natural)
      let fit = min((bounds.width - 32) / natural.width, (bounds.height - 32) / natural.height)
      minimumZoomScale = min(fit, 2)
      maximumZoomScale = max(4, minimumZoomScale * 2)
      if whole || zoomScale < minimumZoomScale { zoomScale = minimumZoomScale }
    }
    center()
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { tiles }
  func scrollViewDidZoom(_ scrollView: UIScrollView) { center() }
  func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) { zoomed?() }

  // A diagram smaller than the screen stays in the middle of it.
  private func center() {
    let x = max(16, (bounds.width - tiles.frame.width) / 2), y = max(16, (bounds.height - tiles.frame.height) / 2)
    let inset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
    if contentInset != inset { contentInset = inset }
  }

  @objc private func toggle(_ tap: UITapGestureRecognizer) {
    zoomed?()
    if zoomScale > minimumZoomScale * 1.01 { setZoomScale(minimumZoomScale, animated: true); return }
    let scale = min(maximumZoomScale, max(1, minimumZoomScale * 2)), point = tap.location(in: tiles)
    let area = CGSize(width: bounds.width / scale, height: bounds.height / scale)
    zoom(to: CGRect(x: point.x - area.width / 2, y: point.y - area.height / 2, width: area.width, height: area.height), animated: true)
  }
}
