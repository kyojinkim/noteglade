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
  private static let renderer = DiagramRenderer {
    guard let folder = Bundle.main.url(forResource: "ReaderDiagrams", withExtension: "bundle"),
          let file = Bundle(url: folder)?.url(forResource: "mermaid.min", withExtension: "js") else { return nil }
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

// The diagram of a code block. Its code takes its place when Mermaid cannot draw it.
struct NoteDiagram<Code: SwiftUI.View>: SwiftUI.View {
  let source: String
  let size: CGFloat
  @ViewBuilder let code: () -> Code
  @Environment(\.colorScheme) private var scheme
  // A drawing that ends late belongs to the text that it was started for, so it never takes the place of another one.
  @State private var outcomes: [Wanted: Diagrams.Outcome] = [:]
  @State private var width: CGFloat = 0
  @State private var enlarged = false

  private struct Wanted: Hashable { let source: String, dark: Bool }
  private var wanted: Wanted { Wanted(source: source, dark: scheme == .dark) }

  var body: some SwiftUI.View {
    Group {
      switch outcomes[wanted] ?? Diagrams.known(source, dark: wanted.dark) {
      case .drawn(let diagram): picture(diagram)
      case .failed:
        VStack(alignment: .leading, spacing: 8) {
          code()
          Text("This diagram couldn’t be drawn.").font(.footnote).foregroundStyle(.secondary)
        }
      case nil:
        RoundedRectangle(cornerRadius: 12).fill(.fill.quaternary).frame(height: 200)
          .overlay { ProgressView().accessibilityLabel("Drawing the diagram") }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    .task(id: wanted) { [wanted] in
      if let outcome = await Diagrams.draw(wanted.source, dark: wanted.dark) { outcomes[wanted] = outcome }
    }
    // The same row can get another text.
    .onChange(of: source) { outcomes = outcomes.filter { $0.key.source == source } }
  }

  private func picture(_ diagram: Diagram) -> some SwiftUI.View {
    // The letters of Mermaid have 16 points. They become a little smaller than the text of the note,
    // and smaller again to fit the width, but a very wide diagram scrolls instead.
    let natural = size * 0.9 / 16
    let room = max(0, width - 28)
    let scale = min(natural, max(natural * 0.65, room / diagram.size.width))
    let fitted = CGSize(width: diagram.size.width * scale, height: diagram.size.height * scale)
    let label = ["Diagram", diagram.title].compactMap { $0 }.joined(separator: ", ")
    // A diagram that reaches the corner starts below the button.
    let top: CGFloat = width - fitted.width < 104 ? 48 : 14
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
    .sheet(isPresented: $enlarged) { DiagramViewer(diagram: diagram, label: label, code: code) }
  }
}

// Draws only the part that is on the screen, so a large diagram needs no large picture in memory.
private struct DiagramDrawing: UIViewRepresentable {
  let page: CGPDFPage

  func makeUIView(context: Context) -> DiagramTiles { DiagramTiles() }
  func updateUIView(_ view: DiagramTiles, context: Context) { view.show(page) }
}

private final class DiagramTiles: UIView {
  private final class Layer: CATiledLayer {
    override class func fadeDuration() -> CFTimeInterval { 0 }
  }
  override class var layerClass: AnyClass { Layer.self }
  // Tiles are drawn on other threads.
  private nonisolated(unsafe) var page: CGPDFPage?
  private nonisolated(unsafe) var area = CGSize.zero

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    isOpaque = false
    isUserInteractionEnabled = false
    (layer as? CATiledLayer)?.tileSize = CGSize(width: 1024, height: 1024)
  }

  required init?(coder: NSCoder) { fatalError() }

  // Tiles for a diagram that is smaller or larger than its own size.
  func zooms() {
    (layer as? CATiledLayer)?.levelsOfDetail = 8
    (layer as? CATiledLayer)?.levelsOfDetailBias = 3
  }

  func show(_ page: CGPDFPage) {
    guard self.page !== page else { return }
    self.page = page
    layer.setNeedsDisplay()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard area != bounds.size else { return }
    area = bounds.size
    layer.setNeedsDisplay()
  }

  nonisolated override func draw(_ layer: CALayer, in context: CGContext) {
    guard let page, area.width > 0, area.height > 0 else { return }
    let box = page.getBoxRect(.mediaBox)
    context.translateBy(x: 0, y: area.height)
    context.scaleBy(x: area.width / box.width, y: -area.height / box.height)
    context.drawPDFPage(page)
  }
}

private struct DiagramViewer<Code: SwiftUI.View>: SwiftUI.View {
  let diagram: Diagram
  let label: String
  @ViewBuilder let code: () -> Code
  @State private var coded = false
  @Environment(\.dismiss) private var dismiss

  var body: some SwiftUI.View {
    NavigationStack {
      ZStack {
        // Stays below the code, so it keeps its zoom and its place.
        DiagramZoom(diagram: diagram)
          .ignoresSafeArea(edges: .bottom)
          .accessibilityLabel(label)
          .opacity(coded ? 0 : 1).allowsHitTesting(!coded).accessibilityHidden(coded)
        if coded { ScrollView { code().padding(16) } }
      }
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
}

private struct DiagramZoom: UIViewRepresentable {
  let diagram: Diagram

  func makeUIView(context: Context) -> DiagramScroll { DiagramScroll(diagram) }
  func updateUIView(_ view: DiagramScroll, context: Context) {}
}

// Starts with the whole diagram on the screen. The tiles are drawn again at each zoom, so lines stay sharp.
final class DiagramScroll: UIScrollView, UIScrollViewDelegate {
  // The one on the screen, so the host of the note can close it.
  private(set) static weak var shown: DiagramScroll?
  private let tiles = DiagramTiles()
  private let natural: CGSize
  private var last = CGSize.zero

  init(_ diagram: Diagram) {
    natural = diagram.size
    super.init(frame: .zero)
    delegate = self
    showsHorizontalScrollIndicator = false
    showsVerticalScrollIndicator = false
    contentInsetAdjustmentBehavior = .never
    tiles.frame = CGRect(origin: .zero, size: natural)
    tiles.zooms()
    tiles.show(diagram.page)
    addSubview(tiles)
    let tap = UITapGestureRecognizer(target: self, action: #selector(toggle(_:)))
    tap.numberOfTapsRequired = 2
    addGestureRecognizer(tap)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil { Self.shown = self }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if bounds.size != last, !bounds.isEmpty {
      let whole = zoomScale <= minimumZoomScale || last == .zero
      last = bounds.size
      let fit = min((bounds.width - 32) / natural.width, (bounds.height - 32) / natural.height)
      minimumZoomScale = min(fit, 2)
      maximumZoomScale = max(4, minimumZoomScale * 2)
      if whole || zoomScale < minimumZoomScale { zoomScale = minimumZoomScale }
    }
    center()
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { tiles }
  func scrollViewDidZoom(_ scrollView: UIScrollView) { center() }

  // A diagram smaller than the screen stays in the middle of it.
  private func center() {
    let x = max(16, (bounds.width - tiles.frame.width) / 2), y = max(16, (bounds.height - tiles.frame.height) / 2)
    let inset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
    if contentInset != inset { contentInset = inset }
  }

  @objc private func toggle(_ tap: UITapGestureRecognizer) {
    if zoomScale > minimumZoomScale * 1.01 { setZoomScale(minimumZoomScale, animated: true); return }
    let scale = min(maximumZoomScale, max(1, minimumZoomScale * 2)), point = tap.location(in: tiles)
    let area = CGSize(width: bounds.width / scale, height: bounds.height / scale)
    zoom(to: CGRect(x: point.x - area.width / 2, y: point.y - area.height / 2, width: area.width, height: area.height), animated: true)
  }
}
