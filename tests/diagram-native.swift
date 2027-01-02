// On macOS, after "npm ci": node scripts/plugins.mjs && swiftc modules/reader/ios/DiagramRenderer.swift tests/diagram-native.swift -o /tmp/diagram-tests && /tmp/diagram-tests
import AppKit
import Network
import WebKit

@MainActor private final class Visits { var count = 0 }

// Draws synthetic diagrams with the app's renderer and the real Mermaid file.
// With a folder as its argument, it also writes each picture there.
@main @MainActor
private struct DiagramCheck {
  static let samples = [
    "flowchart": "graph TD\n  A[시작] --> B{Ready?}\n  B -->|Yes| C[Open the note]\n  B -->|No| D[Wait]",
    "sequence": "sequenceDiagram\n  Phone->>Server: Sign in\n  Server-->>Phone: Session",
    "gantt": "gantt\n  dateFormat YYYY-MM-DD\n  section Plan\n  Write :a1, 2026-01-01, 10d\n  Check :after a1, 5d",
    "pie": "pie title Notes\n  \"Saved\" : 6\n  \"Online\" : 4",
    "class": "classDiagram\n  Note <|-- Dashboard\n  Note : +String title",
    "state": "stateDiagram-v2\n  [*] --> Open\n  Open --> [*]",
    "er": "erDiagram\n  VAULT ||--o{ NOTE : holds",
    "mindmap": "mindmap\n  root((Vault))\n    Notes\n    Images",
    "named": "graph LR\n  accTitle: Reading order\n  A --> B",
    "wide": "graph LR\n" + (0..<40).map { "  N\($0)[Step number \($0)] --> N\($0 + 1)[Step number \($0 + 1)]" }.joined(separator: "\n"),
  ]

  static func main() {
    _ = NSApplication.shared
    Task { @MainActor in
      do { try await run() } catch { fatalError("\(error)") }
      exit(0)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 50) { fatalError("The checks did not finish") }
    RunLoop.main.run()
  }

  static func mermaid() -> String? { try? String(contentsOfFile: "node_modules/mermaid/dist/mermaid.min.js", encoding: .utf8) }

  static func run() async throws {
    let shared = DiagramRenderer(plugins: { try? String(contentsOfFile: "modules/reader/build/plugins.js", encoding: .utf8) }, library: mermaid)
    let folder = CommandLine.arguments.dropFirst().first
    for (name, source) in samples.sorted(by: { $0.key < $1.key }) {
      for dark in [false, true] {
        let diagram = try await shared.draw(source, dark: dark)
        let colors = paint(diagram, dark: dark, to: folder.map { "\($0)/\(name)-\(dark ? "dark" : "light").png" })
        precondition(colors > 3, "\(name) is empty")
        precondition(diagram.title == (name == "named" ? "Reading order" : nil) || name == "pie")
        if name == "wide" { precondition(diagram.size.width > 2000, "A wide diagram was cut or shrunk") }
      }
    }
    // An unfinished diagram fails, and the next one is drawn all the same.
    await fails("graph TD\n  A -->", .invalid, shared)
    await fails("Not a diagram", .invalid, shared)
    _ = try await shared.draw("graph TD\n  A --> B", dark: false)

    // The line stops at its label. The dots are low, so only the label itself is in the middle.
    for (dark, color) in [(false, 0xff), (true, 0x33)] as [(Bool, UInt8)] {
      let labeled = try await shared.draw("graph LR\n  A -->|..........| B", dark: dark)
      precondition(middle(labeled) == [color, color, color], "The line shows through its label: \(middle(labeled))")
    }

    // Mermaid draws only some HTML, and no icons. The rest of the markup leaves its text.
    for (source, clean) in [
      ("graph LR\n  A[\"Name<br/><small>detail</small>\"] -->|<span class='a'>on</span>| B[fa:fa-car Car]", "graph LR\n  A[\"Name<br/>detail\"] -->|on| B[Car]"),
      ("graph LR\n  A[\"<h3>One</h3><div>two</div>\"] --> B[\"<ul><li>a</li><li>b</li></ul>\"]", "graph LR\n  A[\"One<br>two\"] --> B[\"a<br>b\"]"),
      ("graph LR\n  A[\"<div><b>One</b></div><div>two</div>\"] --> B[\"fa:fa-user<br/>User\"]", "graph LR\n  A[\"<b>One</b><br>two\"] --> B[User]"),
      ("graph LR\n  A[\"<img src='https://example.com/a.png'/>Server<hr/>Main<!-- old -->\"] --> B[\"<table><tr><td>a</td><td>b</td></tr></table>\"]", "graph LR\n  A[\"Server<br>Main\"] --> B[\"a b\"]"),
      // Before a label, a slash is a shape, and a word after "subgraph" is the name of a box.
      ("graph LR\n  A[<code>/api/</code>] --<span>open</span>--> B[\"<h3>Steps:</h3><p>one</p>\"]", "graph LR\n  A[\"/api/\"] -->|open| B[\"Steps:<br>one\"]"),
      ("graph LR\n  subgraph fa:fa-database Data\n    Data[(Notes)]\n  end\n  A --> Data", "graph LR\n  subgraph Group [Data]\n    Data[(Notes)]\n  end\n  A --> Data"),
      ("graph LR\n  A[\"One<p>two\"] --> B[\"<a href='https://example.com/?q=<p>a</p>'>Go</a>\"]", "graph LR\n  A[\"One<br>two\"] --> B[\"<a href='https://example.com/'>Go</a>\"]"),
      // A block after bold text has its own line. One inside bold text stays on the line, because bold ends with its line.
      ("graph LR\n  A[\"2**3<p>two</p>4**5\"] --> B[\"`**One**<p>two</p>`\"] --> C[\"`**<div>a</div>b** c`\"] --> D[\"`2 ** 3<p>**End**</p>`\"]", "graph LR\n  A[\"2**3<br>two<br>4**5\"] --> B[\"`**One**<br>two`\"] --> C[\"`**a b** c`\"] --> D[\"`2 ** 3<br>**End**`\"]"),
      // The text of a sequence diagram stays as it is written.
      ("sequenceDiagram\n  A->>B: 200 <p>A long answer with text</p>", "sequenceDiagram\n  A->>B: 200 #lt;p#gt;A long answer with text#lt;/p#gt;"),
      ("mindmap\n  root((<code>Idea</code>))\n    One\n    ::icon(fa fa-book)", "mindmap\n  root((Idea))\n    One"),
    ] {
      let marked = try await shared.draw(source, dark: false), plain = try await shared.draw(clean, dark: false)
      precondition(marked.size == plain.size, "Markup shows in \(source)")
    }
    // A tag or an icon that is all a label has stays, and so does one without an end.
    for (name, source) in [("<div>", "graph LR\n  A[\"<div>\"]"), ("fa:fa-car", "graph LR\n  A[fa:fa-car]"), ("code=<code>", "graph LR\n  A[\"code=<code>\"]")] {
      let kept = try await shared.draw(source, dark: false)
      let written = name.replacingOccurrences(of: "<", with: "#lt;").replacingOccurrences(of: ">", with: "#gt;")
      let plain = try await shared.draw("graph LR\n  A[\"\(written)\"]", dark: false)
      precondition(kept.size == plain.size, "\(name) is gone")
    }
    // A formula is drawn, and a wrong one shows as it is written. Without the plugins both do.
    let formula = "graph LR\n  A[\"$$\\frac{a}{b}$$\"]", wrong = "graph LR\n  A[\"$$\\frac{a$$\"]"
    let bareOne = DiagramRenderer(library: mermaid)
    let drawn = try await shared.draw(formula, dark: false).size, written = try await bareOne.draw(formula, dark: false).size
    precondition(drawn.width < written.width / 1.5, "The formula is not drawn: \(drawn) and \(written)")
    let (kept, same) = (try await shared.draw(wrong, dark: false).size, try await bareOne.draw(wrong, dark: false).size)
    precondition(kept == same, "A wrong formula is gone")
    // What looks like a tag in a formula is none.
    let inside = try await shared.draw("graph LR\n  A[\"$$0<p>q$$\"]", dark: false).size, apart = try await shared.draw("graph LR\n  A[\"$$0 < p > q$$\"]", dark: false).size
    precondition(inside == apart, "A formula lost a part")
    // A formula that goes with its tag leaves the next one in its place.
    let after = try await shared.draw("graph LR\n  A[\"<!-- $$xxxxxxxx$$ -->$$\\frac{a}{b}$$\"]", dark: false).size
    precondition(after == drawn, "Another formula took the place")
    // When the plugins take too long, the next diagram gets a new page with its formulas.
    var slow = true
    let late = DiagramRenderer(limit: .seconds(3), plugins: {
      defer { slow = false }
      return slow ? "await new Promise(done => setTimeout(done, 30000))" : try? String(contentsOfFile: "modules/reader/build/plugins.js", encoding: .utf8)
    }, library: mermaid)
    await fails(formula, .slow, late)
    let again = try await late.draw(formula, dark: false).size
    precondition(again == drawn, "The formulas did not come back")
    // The same when the time is over just as the plugins are there, here because the app is busy.
    var busy = true
    let blocked = DiagramRenderer(limit: .milliseconds(1500), plugins: {
      if busy { DispatchQueue.main.async { Thread.sleep(forTimeInterval: 1.7) } }
      busy = false
      return try? String(contentsOfFile: "modules/reader/build/plugins.js", encoding: .utf8)
    }, library: mermaid)
    _ = try? await blocked.draw(formula, dark: false)
    let next = try await blocked.draw(formula, dark: false).size
    precondition(next == drawn, "The next page has no formulas")
    // The lines of a hand-drawn box leave parts of it empty.
    let box = "graph LR\n  A[Box]", sketch = "---\nconfig:\n  look: handDrawn\n---\n" + box
    let (lines, sheet) = (paint(try await shared.draw(sketch, dark: false), dark: false, to: nil), paint(try await shared.draw(box, dark: false), dark: false, to: nil))
    precondition(lines > sheet * 2, "The look is not hand-drawn: \(lines) and \(sheet) colors")
    // A day off is dark in the dark. The plan has one weekend in the middle, and nothing else there.
    let plan = try await shared.draw("gantt\n  dateFormat YYYY-MM-DD\n  excludes weekends\n  section A\n  One :2026-01-02, 1d\n  section B\n  Two :2026-01-06, 30h", dark: true)
    precondition(middle(plan).allSatisfy { $0 < 0xa0 }, "A day off shines: \(middle(plan))")
    // A type is no markup.
    let typed = try await shared.draw("graph LR\n  A[\"List<String>\"]", dark: false), bare = try await shared.draw("graph LR\n  A[\"List\"]", dark: false)
    precondition(typed.size.width > bare.size.width, "The type of a list is gone")

    // Several at the same time, as in a note that opens.
    async let first = shared.draw("graph LR\n  A --> B", dark: false)
    async let second = shared.draw("graph TD\n  A --> B --> C --> D", dark: false)
    let sizes = try await (first.size, second.size)
    precondition(sizes.0.width > sizes.0.height && sizes.1.height > sizes.1.width, "The diagrams were mixed up")

    await aLateDrawingReplacesNoOther()

    // A script that never ends is stopped with its web view. The next diagram gets a new one.
    var stuck = true
    let hasty = DiagramRenderer(limit: .seconds(3)) {
      defer { stuck = false }
      return stuck ? "var mermaid = { initialize() {}, registerPlugins() {}, render() { for (;;); } }" : mermaid()
    }
    await fails("graph TD\n  A --> B", .slow, hasty)
    // The same when the time is over before there is a web view.
    await fails("graph TD\n  A --> B", .slow, DiagramRenderer(limit: .zero) {
      "var mermaid = { initialize() {}, registerPlugins() {}, render() { for (;;); } }"
    })
    _ = try await hasty.draw("graph TD\n  A --> B", dark: false)

    // Even markup that Mermaid let through could not run or load anything. The second drawing reports on the first.
    let visits = Visits()
    let server = try NWListener(using: .tcp, on: .any)
    server.newConnectionHandler = { connection in
      MainActor.assumeIsolated { visits.count += 1 }
      connection.cancel()
    }
    server.start(queue: .main)
    while server.port == nil || server.port == .any { try await Task.sleep(for: .milliseconds(20)) }
    let address = "http://127.0.0.1:\(server.port!)"
    let hostile = DiagramRenderer {
      """
      var count = 0, mermaid = { initialize() {}, registerPlugins() {}, async render() {
        if (count++) return { svg: `<svg viewBox="0 0 50 50"><title>${document.documentElement.dataset.ran ?? 'Safe'}</title></svg>` };
        return { svg: `<svg viewBox="0 0 50 50"><image href="\(address)/a" width="9" height="9"/></svg><img src="\(address)/b">
          <img src="data:," onerror="document.documentElement.dataset.ran = 'Ran'"><style>@import "\(address)/c";</style>
          <iframe src="\(address)/d"></iframe><meta http-equiv="refresh" content="0;url=\(address)/e">` };
      } };
      """
    }
    _ = try await hostile.draw("", dark: false)
    try await Task.sleep(for: .seconds(1))
    let report = try await hostile.draw("", dark: false).title
    precondition(report == "Safe" && visits.count == 0, "\(report ?? "Nothing") with \(visits.count) requests")

    await fails("graph TD\n  A --> B", .unavailable, DiagramRenderer { nil })
    print("Mermaid passed with \(samples.count) kinds of diagrams")
  }

  // A diagram that changes while the old one is still being drawn.
  static func aLateDrawingReplacesNoOther() async {
    let place = DiagramPlace<String>()
    let old = DiagramPlace<String>.Wanted(source: "old", dark: false), new = DiagramPlace<String>.Wanted(source: "new", dark: false)
    let night = DiagramPlace<String>.Wanted(source: "new", dark: true)
    // Starts the old drawing, which ends only when the test says so.
    var late: Task<Void, Never>!, end: CheckedContinuation<Void, Never>!
    await withCheckedContinuation { started in
      late = Task {
        await place.fill(old) { wanted in
          await withCheckedContinuation { end = $0; started.resume() }
          return wanted.source
        }
      }
    }
    late.cancel()
    await place.fill(new) { $0.source }
    end.resume()
    await late.value
    precondition(place[new] == "new" && place[old] == nil, "The old drawing took the place of the new one")
    // The other appearance of the same text keeps its own drawing, and one that left the screen draws nothing.
    await place.fill(night) { _ in "night" }
    await place.fill(new) { _ in nil }
    precondition(place[new] == "new" && place[night] == "night")
  }

  static func fails(_ source: String, _ expected: DiagramFailure, _ renderer: DiagramRenderer) async {
    do {
      _ = try await renderer.draw(source, dark: false)
      fatalError("Drew an invalid diagram")
    } catch { precondition(error as? DiagramFailure == expected, "\(error) instead of \(expected)") }
  }

  static func middle(_ diagram: Diagram) -> [UInt8] {
    var pixel = [UInt8](repeating: 0, count: 4)
    let context = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.translateBy(x: -diagram.size.width / 2, y: -diagram.size.height / 2)
    context.drawPDFPage(diagram.page)
    return Array(pixel.prefix(3))
  }

  // The number of different colors in the picture.
  static func paint(_ diagram: Diagram, dark: Bool, to file: String?) -> Int {
    let width = Int(diagram.size.width), height = Int(diagram.size.height)
    let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.setFillColor(gray: dark ? 0.1 : 1, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.drawPDFPage(diagram.page)
    let pixels = context.data!.bindMemory(to: UInt32.self, capacity: width * height)
    let colors = Set(UnsafeBufferPointer(start: pixels, count: width * height)).count
    if let file {
      let image = NSBitmapImageRep(cgImage: context.makeImage()!)
      try! image.representation(using: .png, properties: [:])!.write(to: URL(filePath: file))
    }
    return colors
  }
}
