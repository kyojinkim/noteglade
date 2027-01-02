package io.github.noteglade.reader

import android.content.Intent
import android.graphics.Bitmap
import android.content.ClipboardManager
import android.content.res.Configuration
import android.graphics.BitmapFactory
import android.os.SystemClock
import android.view.MotionEvent
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

// From android/, with an emulator or a phone connected: ./gradlew :reader:connectedDebugAndroidTest
// Draws diagrams with the real Mermaid file in a real WebView, and a note with every kind of block.
@RunWith(AndroidJUnit4::class)
class DiagramTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val context = instrumentation.targetContext
  private fun library() = context.assets.open("mermaid.min.js").use { it.readBytes() }

  private fun plugins() = context.assets.open("plugins.js").use { it.readBytes() }

  private suspend fun problem(renderer: DiagramRenderer, source: String) =
    try { renderer.draw(source, false); null } catch (e: DiagramFailure) { e.problem }

  @Test fun everyKindOfDiagramIsAPictureInBothAppearances() = runBlocking {
    val renderer = DiagramRenderer(context) { library() }
    val sources = listOf(
      "flowchart LR\n A[시작] --> B{Choice}\n B --> C[End]", "sequenceDiagram\n A->>B: Hello\n B-->>A: Hi",
      "classDiagram\n Animal <|-- Duck", "stateDiagram-v2\n [*] --> Still\n Still --> [*]", "erDiagram\n A ||--o{ B : has",
      "gantt\n title Plan\n section A\n One :a1, 2026-01-01, 3d", "pie title Pets\n \"Dogs\" : 3\n \"Cats\" : 2",
      "mindmap\n root((Idea))\n  One\n  Two", "gitGraph\n commit\n branch b\n commit", "timeline\n title T\n 2026 : A : B")
    for (dark in listOf(false, true)) for (source in sources) {
      val diagram = renderer.draw(source, dark)
      val image = BitmapFactory.decodeByteArray(diagram.png, 0, diagram.png.size)
      assertTrue(source, image.width >= diagram.width && image.height >= diagram.height)
      assertTrue(source, image.width <= 4096 && image.height <= 4096)
      val colors = (0 until 4000).map { image.getPixel((it * 37) % image.width, (it * 101) % image.height) }.toSet()
      assertTrue("$source is empty", colors.size > 1)
    }
    // Several at once share one page and wait for each other.
    val sizes = List(3) { async { renderer.draw(sources[it], false).width } }.awaitAll()
    assertEquals(3, sizes.toSet().size)
  }

  @Test fun wrongTextIsNoDiagramAndTheNextOneStillDraws() = runBlocking {
    val renderer = DiagramRenderer(context) { library() }
    assertEquals(DiagramProblem.INVALID, problem(renderer, "flowchart LR\n A --> "))
    assertEquals(DiagramProblem.INVALID, problem(renderer, "plain words"))
    assertNull(problem(renderer, "flowchart LR\n A --> B"))
  }

  @Test fun aLabelIsDrawnWithoutTheMarkupThatMermaidDoesNotDraw() = runBlocking {
    val renderer = DiagramRenderer(context) { library() }
    for ((source, clean) in listOf(
      "flowchart LR\n A[\"Name<br/><small>detail</small>\"] -->|<span class='a'>on</span>| B[fa:fa-car Car]" to "flowchart LR\n A[\"Name<br/>detail\"] -->|on| B[Car]",
      "flowchart LR\n A[\"<h3>One</h3><div>two</div>\"] --> B[\"<ul><li>a</li><li>b</li></ul>\"]" to "flowchart LR\n A[\"One<br>two\"] --> B[\"a<br>b\"]",
      "flowchart LR\n A[\"<div><b>One</b></div><div>two</div>\"] --> B[\"fa:fa-user<br/>User\"]" to "flowchart LR\n A[\"<b>One</b><br>two\"] --> B[User]",
      "flowchart LR\n A[\"<img src='https://example.com/a.png'/>Server<hr/>Main<!-- old -->\"] --> B[\"<table><tr><td>a</td><td>b</td></tr></table>\"]" to "flowchart LR\n A[\"Server<br>Main\"] --> B[\"a b\"]",
      // Before a label, a slash is a shape.
      "flowchart LR\n A[<code>/api/</code>] --> B[\"<h3>Steps:</h3><p>one</p>\"]" to "flowchart LR\n A[\"/api/\"] --> B[\"Steps:<br>one\"]",
      // A tag or an icon that is all a label has stays, and so does one without an end.
      "flowchart LR\n A[\"<div>\"] --> B[\"code=<code>\"]" to "flowchart LR\n A[\"#lt;div#gt;\"] --> B[\"code=#lt;code#gt;\"]",
      "flowchart LR\n A[\"One<p>two\"]" to "flowchart LR\n A[\"One<br>two\"]",
      // A block after bold text has its own line. One inside bold text stays on the line, because bold ends with its line.
      "flowchart LR\n A[\"2**3<p>two</p>4**5\"] --> B[\"`**One**<p>two</p>`\"] --> C[\"`**<div>a</div>b** c`\"] --> D[\"`2 ** 3<p>**End**</p>`\"]" to "flowchart LR\n A[\"2**3<br>two<br>4**5\"] --> B[\"`**One**<br>two`\"] --> C[\"`**a b** c`\"] --> D[\"`2 ** 3<br>**End**`\"]",
      // The text of a sequence diagram stays as it is written.
      "sequenceDiagram\n A->>B: 200 <p>Hello</p>" to "sequenceDiagram\n A->>B: 200 #lt;p#gt;Hello#lt;/p#gt;",
      "mindmap\n root((<code>Idea</code>))\n  One\n  ::icon(fa fa-book)" to "mindmap\n root((Idea))\n  One")) {
      val marked = renderer.draw(source, false)
      val plain = renderer.draw(clean, false)
      assertArrayEquals(source, plain.png, marked.png)
    }
    assertNull(problem(renderer, "flowchart LR\n A[fa:fa-car] -- fa:fa-ban --> B[fa:fa-car fa:fa-bus]"))
    // A type is no markup.
    assertTrue(renderer.draw("flowchart LR\n A[\"List<String>\"]", false).width > renderer.draw("flowchart LR\n A[\"List\"]", false).width)
  }

  @Test fun aFormulaIsDrawnAndAWrongOneShowsAsItIsWritten() = runBlocking {
    val renderer = DiagramRenderer(context, plugins = { plugins() }) { library() }
    val (drawn, wrong) = listOf("\\frac{a}{b}", "\\frac{a").map { renderer.draw("flowchart LR\n A[\"$$" + it + "$$\"]", true) }
    val written = renderer.draw("flowchart LR\n A[\"#36;#36;\\frac{a}{b}#36;#36;\"]", true)
    assertTrue("${drawn.width} and ${written.width}", drawn.width < written.width / 1.5)
    assertTrue("${wrong.width}", wrong.width > drawn.width * 1.5)
    // A formula that goes with its tag leaves the next one in its place.
    assertArrayEquals(drawn.png, renderer.draw("flowchart LR\n A[\"<!-- $$" + "x$$ -->$$" + "\\frac{a}{b}$$\"]", true).png)
  }

  @Test fun aHandDrawnDiagramLooksSo() = runBlocking {
    val renderer = DiagramRenderer(context, plugins = { plugins() }) { library() }
    val (sketch, sheet) = listOf("handDrawn", "classic").map { renderer.draw("---\nconfig:\n  look: $it\n---\nflowchart LR\n A[Box]", false).png.size }
    assertTrue("$sketch and $sheet", sketch > sheet * 1.5)
  }

  @Test fun aDiagramThatNeverEndsStopsAndDisturbsNoOtherPage() = runBlocking {
    // Like a dashboard: a web view that does not handle the end of its process.
    lateinit var other: WebView
    instrumentation.runOnMainSync {
      other = WebView(context).apply { settings.javaScriptEnabled = true; loadData("<p>other</p>", "text/html", "utf-8") }
    }
    var stuck = true
    val renderer = DiagramRenderer(context, limit = 3000) {
      if (stuck) "var mermaid={initialize(){},registerPlugins(){},render(){for(;;);}}".toByteArray() else library()
    }
    val start = System.currentTimeMillis()
    assertEquals(DiagramProblem.SLOW, problem(renderer, "a"))
    assertTrue(System.currentTimeMillis() - start < 6000)
    assertFalse(renderer.open)
    stuck = false
    assertNull(problem(renderer, "flowchart LR\n A --> B"))
    val answer = CompletableDeferred<String>()
    instrumentation.runOnMainSync { other.evaluateJavascript("document.body.innerText") { answer.complete(it) } }
    assertEquals("\"other\"", withTimeout(3000) { answer.await() })
    instrumentation.runOnMainSync { other.destroy() }
  }

  @Test fun theViewClosesWhenItRestsAndAMissingFileIsNoCrash() = runBlocking {
    val renderer = DiagramRenderer(context, rest = 300) { library() }
    assertNull(problem(renderer, "flowchart LR\n A --> B"))
    delay(1000)
    assertFalse(renderer.open)
    assertNull(problem(renderer, "flowchart LR\n A --> B"))
    assertEquals(DiagramProblem.UNAVAILABLE, problem(DiagramRenderer(context) { throw java.io.IOException() }, "a"))
  }

  @Test fun aDiagramRunsNoScriptAndLoadsNothing() = runBlocking {
    val asked = AtomicInteger()
    ServerSocket(0, 50, InetAddress.getByName("127.0.0.1")).use { server ->
      thread { runCatching { while (true) server.accept().use { asked.incrementAndGet() } } }
      val at = "https://127.0.0.1:${server.localPort}"
      val renderer = DiagramRenderer(context) { library() }
      for (source in listOf(
        "%%{init: {\"securityLevel\":\"loose\",\"themeCSS\":\"@import url($at/a.css); * { background: url($at/b.png) }\",\"flowchart\":{\"htmlLabels\":true}}}%%\n" +
          "flowchart LR\n A[\"<img src='$at/c.png' onerror='new Image().src=&quot;$at/d.png&quot;'>\"] --> B[\"<iframe src='$at/e'></iframe>\"]\n" +
          " click A \"$at/f\" _self",
        "flowchart LR\n A@{ img: \"$at/h.png\", label: \"x\", w: 60, h: 60 } --> B",
        "sequenceDiagram\n A->>B: </script><script>location='$at/i'</script>",
      )) assertNull(source, problem(renderer, source))
      // Mermaid does not accept an address in a style.
      assertEquals(DiagramProblem.INVALID, problem(renderer, "flowchart LR\n A --> B\n style B fill:url($at/g.png)"))
      delay(1500)
      assertNull(problem(renderer, "flowchart LR\n A --> B"))
      assertEquals(0, asked.get())
    }
  }

  @After fun light() { shell("cmd uimode night no") }
  private fun shell(command: String) = instrumentation.uiAutomation.executeShellCommand(command)
    .let { android.os.ParcelFileDescriptor.AutoCloseInputStream(it).use { stream -> stream.readBytes().decodeToString() } }

  // For a look at the screen: the pictures are in the files folder of the test app.
  @Test fun aNoteDrawsItsBlocks() {
    fun run(text: String, vararg more: Pair<String, Any>) = JSONObject(mapOf("text" to text, *more))
    fun text(vararg runs: JSONObject) = JSONObject().put("kind", "text").put("runs", JSONArray(runs.toList()))
    fun code(text: String, vararg runs: JSONObject) = JSONObject().put("kind", "code").put("text", text)
      .apply { if (runs.isNotEmpty()) put("runs", JSONArray(runs.toList())) }
    fun JSONObject.within(callout: String?) = apply { put("quote", true); if (callout != null) put("callout", callout) }
    val sql = arrayOf(run("SELECT", "color" to "keyword"), run(" id, "), run("name", "color" to "attr"), run(" FROM notes "), run("-- all of them, on one long line\n", "color" to "comment"),
      run("WHERE", "color" to "keyword"), run(" n = "), run("42", "color" to "number"), run(" AND t = "), run("'메모'", "color" to "string"), run(";"))
    val diff = arrayOf(run("- old line", "color" to "removed"), run("\n"), run("+ new line", "color" to "added"), run("\n  same"), run("\nfn", "color" to "name"))
    fun joined(runs: Array<JSONObject>) = runs.joinToString("") { it.getString("text") }
    val blocks = JSONArray(listOf(
      text(run("Links: "), run("Site", "web" to 0), run(" and a "), run("highlight", "mark" to true), run(", a note"), run("[1]", "note" to true),
        run(", H"), run("2", "sub" to true), run("O, x"), run("2", "sup" to true), run(", "), run("under", "underline" to true), run("both", "underline" to true, "strike" to true)),
      code(joined(sql), *sql).put("lang", "sql"), code("npm install"),
      code(joined(diff), *diff).put("lang", "diff").put("marker", "1.").put("depth", 1),
      code("quoted").within(null),
      text(run("A tip")).within("tip").put("title", true), text(run("Its text")).within("tip"), code("inside").within("tip"),
      code("flowchart LR\n A[시작] --> B{Choice}\n B --> C[End]").put("lang", "mermaid").put("diagram", true),
      code("flowchart LR\n A -->").put("diagram", true),
      text(run("The note")).put("marker", "[1]").put("depth", 1)))
    val page = JSONObject("""{"kind":"reader","preview":true,"fontSize":17,"info":{"offline":false},"images":[],"links":[],"title":"T"}""")
    val folder = context.getExternalFilesDir(null)!!
    for (mode in listOf("light", "dark")) {
      shell("cmd uimode night " + if (mode == "dark") "yes" else "no")
      val screen = instrumentation.startActivitySync(Intent(context, ComponentActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as ComponentActivity
      instrumentation.runOnMainSync { screen.setContent { ReaderScreen(page, blocks) { _, _, _ -> } } }
      Thread.sleep(6000)
      save(File(folder, "$mode.png"))
      if (mode == "light") {
        tap("Copy code")
        assertNotNull(find("Copied"))
        assertNotNull(find("sql"))
        instrumentation.runOnMainSync {
          assertEquals(joined(sql), context.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text.toString())
        }
      }
      // Below: the diagrams.
      drag()
      save(File(folder, "$mode-end.png"))
      if (mode == "light") {
        tap("Enlarge diagram")
        Thread.sleep(1500)
        save(File(folder, "enlarged.png"))
        // The code of the diagram, with its own copy button.
        tap("Code")
        save(File(folder, "enlarged-code.png"))
        tap("Copy code")
        instrumentation.runOnMainSync {
          assertEquals("flowchart LR\n A[시작] --> B{Choice}\n B --> C[End]",
            context.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text.toString())
        }
        assertNull(find("Enlarge diagram"))
        tap("Diagram")
        assertNull(find("Copy code"))
        tap("Close")
        assertNull(find("Close"))
      }
      instrumentation.runOnMainSync { screen.finish() }
    }
  }

  @Test fun anHtmlBoxShowsItsCodeInPlace() {
    val html = "<h2>Prices</h2>\n<table>\n  <tr><th>Plan</th><th>Price</th></tr>\n  <tr><td>One</td><td>0</td></tr>\n</table>\n<ul><li>First</li></ul>"
    fun text(text: String) = JSONObject().put("kind", "text").put("runs", JSONArray(listOf(JSONObject().put("text", text))))
    fun cell(text: String) = JSONArray(listOf(JSONObject().put("text", text)))
    fun box(at: Int, code: String, change: JSONObject.() -> Unit, vararg drawn: JSONObject) =
      listOf(JSONObject().put("kind", "html").put("lang", "html").put("text", code).apply(change), *drawn).onEach { it.put("box", at) }
    val table = JSONObject().put("kind", "table").put("rows", JSONArray(listOf(JSONArray(listOf(cell("Plan"), cell("Price"))), JSONArray(listOf(cell("One"), cell("0"))))))
    val blocks = JSONArray(listOf(text("Above")) +
      box(1, html, {}, text("Prices").put("heading", 2), table, text("First").put("marker", "•").put("depth", 1)) + text("Below") +
      text("A tip").put("quote", true).put("callout", "tip").put("title", true) +
      box(7, "<p>In a tip</p>", { put("quote", true).put("callout", "tip") }, text("In a tip")) + text("Still the tip").put("quote", true).put("callout", "tip") +
      box(10, "<p>In a list</p>", { put("depth", 2) }, text("In a list"), text("A quote").put("quote", true)) +
      box(13, "<p>In a quote</p>", { put("quote", true) }, text("In a quote"), text("More")))
    val page = JSONObject("""{"kind":"reader","preview":true,"fontSize":17,"info":{"offline":false},"images":[],"links":[],"title":"T"}""")
    val folder = context.getExternalFilesDir(null)!!
    for (mode in listOf("light", "dark")) {
      shell("cmd uimode night " + if (mode == "dark") "yes" else "no")
      val screen = instrumentation.startActivitySync(Intent(context, ComponentActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as ComponentActivity
      instrumentation.runOnMainSync { screen.setContent { ReaderScreen(page, blocks) { _, _, _ -> } } }
      await("Show code")
      save(File(folder, "$mode-html.png"))
      assertNull(find("Copy code"))
      for (drawn in listOf("Prices", "•  First")) assertNotNull(drawn, find(drawn))
      tap("Show code")
      save(File(folder, "$mode-html-code.png"))
      assertNotNull(find(html))
      // What was drawn from the code makes room for it, and the rest of the note stays.
      for (drawn in listOf("Prices", "•  First")) assertNull(drawn, find(drawn))
      for (rest in listOf("Above", "Below", "In a tip")) assertNotNull(find(rest))
      tap("Copy code")
      instrumentation.runOnMainSync {
        assertEquals(html, context.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text.toString())
      }
      tap("Show preview")
      assertNull(find("Copy code"))
      assertNotNull(find(html.substringAfter("<h2>").substringBefore("<")))
      instrumentation.runOnMainSync { screen.finish() }
    }
  }

  @Test fun aNoteEndsAboveWhatCoversIt() {
    val blocks = JSONArray((1..30).map { JSONObject().put("kind", "text").put("runs", JSONArray(listOf(JSONObject().put("text", "Line $it")))) })
    val page = JSONObject("""{"kind":"reader","fontSize":17,"info":{"offline":false},"images":[],"links":[],"title":"T","full":true,"bottom":100}""")
    val screen = instrumentation.startActivitySync(Intent(context, ComponentActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as ComponentActivity
    instrumentation.runOnMainSync { screen.setContent { ReaderScreen(page, blocks) { _, _, _ -> } } }
    await("Line 1")
    // The lines are short, so this also moves the empty space beside them.
    // At the end of the note the last line stays where it is.
    var end: Int? = null
    for (swipe in 1..8) {
      val before = end
      drag()
      end = find("Line 30")?.let { line -> android.graphics.Rect().also { line.refresh(); line.getBoundsInScreen(it) }.bottom }
      if (end != null && end == before) break
    }
    val space = context.resources.displayMetrics.run { (screen.window.decorView.height - checkNotNull(end)) / density }
    assertTrue("$space", space >= 115)
    instrumentation.runOnMainSync { screen.finish() }
  }

  @Test fun theCodeOfAnHtmlBoxStaysOpenWhenTheRestOfTheNoteChanges() {
    fun text(text: String) = JSONObject().put("kind", "text").put("runs", JSONArray(listOf(JSONObject().put("text", text))))
    // One line this long also has to open.
    val long = "<p>Long</p><!-- " + "x".repeat(80_000) + " -->"
    fun note(first: String, code: String) = JSONArray(listOf(text(first), JSONObject().put("kind", "html").put("lang", "html").put("text", code).put("box", 1),
      text("Drawn").put("box", 1), text("Drawn too").put("box", 1)) + (1..60).map { text("Line $it") })
    var blocks by mutableStateOf(note("Above", long))
    var position = ""
    val page = JSONObject("""{"kind":"reader","preview":true,"fontSize":17,"info":{"offline":false},"images":[],"links":[],"title":"T"}""")
    val screen = instrumentation.startActivitySync(Intent(context, ComponentActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as ComponentActivity
    instrumentation.runOnMainSync { screen.setContent { ReaderScreen(page, blocks) { action, value, _ -> if (action == "position") position = value } } }
    await("Show code")
    tap("Show code")
    await("Show preview")
    save(File(context.getExternalFilesDir(null)!!, "html-long.png"))
    instrumentation.runOnMainSync { blocks = note("Changed", long) }
    await("Changed")
    assertNotNull(find("Show preview"))
    assertNull(find("Drawn"))
    // The place in the note is that of the block at the top of the screen. Only the space below that block can be left there.
    drag()
    // On a slow device the lines on the screen are known a little later than the place.
    val end = System.currentTimeMillis() + 15_000
    var top: Int
    var lines: List<Int>
    do {
      top = position.substringBefore(":").toInt()
      // An answer from before the scroll cannot refresh.
      lines = (1..60).filter { find("Line $it")?.refresh() == true }
    } while (lines.first() - (top - 3) !in 0..1 && System.currentTimeMillis() < end)
    assertTrue("$top $lines", top > 3 && lines.first() - (top - 3) in 0..1)
    // Another box in its place starts with what is drawn from it.
    repeat(3) { drag(up = true) }
    await("Show preview")
    instrumentation.runOnMainSync { blocks = note("Changed again", "<p>Other</p>") }
    await("Changed again")
    assertNotNull(find("Show code"))
    assertNotNull(find("Drawn"))
    instrumentation.runOnMainSync { screen.finish() }
  }

  @Test fun anEnlargedDiagramStaysOpenInAnotherAppearance() {
    var dark by mutableStateOf(false)
    val screen = instrumentation.startActivitySync(Intent(context, ComponentActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as ComponentActivity
    instrumentation.runOnMainSync {
      screen.setContent {
        val appearance = Configuration(LocalConfiguration.current).apply { uiMode = if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO }
        CompositionLocalProvider(LocalConfiguration provides appearance) {
          Box(Modifier.safeDrawingPadding()) { NoteDiagram("gitGraph\n commit\n branch b\n commit", 17) { Text("The code") } }
        }
      }
    }
    await("Enlarge diagram")
    tap("Enlarge diagram")
    await("Code")
    val (width, height) = context.resources.displayMetrics.run { widthPixels to heightPixels }
    // A double tap. Two commands of the shell are too slow for one.
    repeat(2) {
      for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
        val now = SystemClock.uptimeMillis()
        instrumentation.sendPointerSync(MotionEvent.obtain(now, now, action, width / 2f, height / 2f, 0))
      }
      Thread.sleep(80)
    }
    Thread.sleep(500)
    val folder = context.getExternalFilesDir(null)!!
    save(File(folder, "zoomed-light.png"))
    tap("Code")
    // Nothing has drawn it in dark before.
    instrumentation.runOnMainSync { dark = true }
    Thread.sleep(4000)
    assertNotNull(find("Close"))
    assertNotNull(find("The code"))
    tap("Diagram")
    save(File(folder, "zoomed-dark.png"))
    instrumentation.runOnMainSync { screen.finish() }
  }

  // TalkBack does not read the hint, so the test looks at the place where it is.
  @Test fun theHintToZoomComesOnce() {
    val seen = context.getSharedPreferences("reader", android.content.Context.MODE_PRIVATE)
    val screen = instrumentation.startActivitySync(Intent(context, ComponentActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as ComponentActivity
    instrumentation.runOnMainSync {
      screen.setContent { Box(Modifier.safeDrawingPadding()) { NoteDiagram("flowchart LR\n Hint --> Once", 17) { Text("The code") } } }
    }
    await("Enlarge diagram")
    fun enlarge() { tap("Enlarge diagram"); Thread.sleep(600) }
    seen.edit().clear().commit()
    tap("Enlarge diagram")
    await("Close")
    // A phone that has just started can take longer to open the view.
    val end = System.currentTimeMillis() + 10_000
    var hint = hinted()
    while (!hint && System.currentTimeMillis() < end) { Thread.sleep(100); hint = hinted() }
    assertTrue("No hint", hint)
    Thread.sleep(2500)
    assertFalse("The hint stays", hinted())
    tap("Close")
    enlarge()
    assertFalse("The hint came again", hinted())
    tap("Close")
    // The code ends it too.
    seen.edit().clear().commit()
    enlarge()
    tap("Code")
    tap("Diagram")
    assertFalse("The hint came back after the code", hinted())
    tap("Close")
    instrumentation.runOnMainSync { screen.finish() }
  }

  // Whether the lower part of the screen has anything on it. The bar of the system is below that.
  private fun hinted(): Boolean {
    val screen = instrumentation.uiAutomation.takeScreenshot().copy(Bitmap.Config.ARGB_8888, false)
    val x = screen.width / 2
    return (screen.height * 80 / 100 until screen.height * 95 / 100).map { screen.getPixel(x, it) }.distinct().size > 1
  }

  private fun drag(up: Boolean = false) {
    val (width, height) = context.resources.displayMetrics.run { widthPixels to heightPixels }
    val (from, to) = if (up) height * 3 / 10 to height * 9 / 10 else height * 8 / 10 to height / 10
    shell("input swipe ${width / 2} $from ${width / 2} $to 300")
    Thread.sleep(3500)
  }
  private fun find(label: String): android.view.accessibility.AccessibilityNodeInfo? {
    fun search(node: android.view.accessibility.AccessibilityNodeInfo?): android.view.accessibility.AccessibilityNodeInfo? {
      if (node == null || node.contentDescription?.toString() == label || node.text?.toString() == label) return node
      return (0 until node.childCount).firstNotNullOfOrNull { search(node.getChild(it)) }
    }
    instrumentation.waitForIdleSync()
    return search(instrumentation.uiAutomation.rootInActiveWindow)
  }
  private fun await(label: String) {
    val end = System.currentTimeMillis() + 15_000
    while (find(label) == null && System.currentTimeMillis() < end) Thread.sleep(200)
    // The screen can still move.
    Thread.sleep(500)
  }
  private fun tap(label: String) {
    // The first answer can still have the place from before a scroll.
    val area = android.graphics.Rect().also { checkNotNull(find(label)) { "No $label" }.apply { refresh() }.getBoundsInScreen(it) }
    shell("input tap ${area.centerX()} ${area.centerY()}")
    Thread.sleep(500)
  }
  private fun save(file: File) = file.outputStream().use { instrumentation.uiAutomation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 90, it) }
}
