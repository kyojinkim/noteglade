package io.github.noteglade.reader

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.*
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.util.UUID
import kotlin.math.roundToInt

// A drawn diagram: a PNG with more pixels than its size, so it stays sharp when it is enlarged.
// The title is what the author calls it, for TalkBack.
internal class Diagram(val png: ByteArray, val width: Float, val height: Float, val title: String)

internal enum class DiagramProblem { UNAVAILABLE, INVALID, SLOW }
internal class DiagramFailure(val problem: DiagramProblem) : Exception(problem.name)

// Mermaid needs a browser to measure text. One hidden web view draws every diagram,
// and the note shows the result as a picture, so no web content is on the screen.
internal class DiagramRenderer(context: Context, private val limit: Long = 10_000, private val rest: Long = 20_000,
    private val plugins: () -> ByteArray = { byteArrayOf() }, private val library: () -> ByteArray) {
  private val context = context.applicationContext
  private val turn = Mutex()
  private val main = CoroutineScope(SupervisorJob() + Dispatchers.Main)
  private var browser: Browser? = null
  private var idle: Job? = null
  internal val open get() = browser != null

  // One at a time, because they share one page.
  suspend fun draw(source: String, dark: Boolean): Diagram = withContext(Dispatchers.Main) {
    turn.withLock {
      idle?.cancel()
      try {
        // A diagram that takes too long takes its web view with it. The next one gets a new view.
        withTimeoutOrNull(limit) { attempt(source, dark) } ?: run {
          withContext(NonCancellable) { browser?.stop() }
          close()
          throw DiagramFailure(DiagramProblem.SLOW)
        }
      } finally {
        // Mermaid takes a lot of memory, so it does not stay after the last diagram.
        idle = main.launch { delay(rest); close() }
      }
    }
  }

  private suspend fun attempt(source: String, dark: Boolean): Diagram {
    val current = browser ?: try {
      Browser(context, withContext(Dispatchers.IO) { library() }, plugins) { if (browser === it) close() }.also { browser = it }
    } catch (e: CancellationException) { throw e } catch (_: Exception) {
      // Android System WebView can be missing or turned off.
      throw DiagramFailure(DiagramProblem.UNAVAILABLE)
    }
    val answer = current.draw(source, dark)
    val width = answer.optDouble("width").toFloat()
    val height = answer.optDouble("height").toFloat()
    val picture = answer.optString("picture").removePrefix(PNG)
    if (!width.isFinite() || !height.isFinite() || width < 1 || height < 1 || picture.isEmpty()) throw DiagramFailure(DiagramProblem.INVALID)
    val png = withContext(Dispatchers.Default) { Base64.decode(picture, Base64.DEFAULT) }
    return Diagram(png, width, height, answer.optString("title"))
  }

  private fun close() {
    browser?.close()
    browser = null
  }
}

private const val PNG = "data:image/png;base64,"

private class Browser(context: Context, private val library: ByteArray, private val plugins: () -> ByteArray, private val gone: (Browser) -> Unit) {
  private val origin = "https://" + UUID.randomUUID() + ".invalid"
  private val view = WebView(context)
  // Web views of one profile share a process, and a script that never ends blocks all of them.
  // A profile of its own makes it safe to stop the process of the diagrams: a dashboard has another one.
  private val alone = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
  private val ended = CompletableDeferred<Unit>()
  private val ready = CompletableDeferred<WebMessagePort>()
  // The answer that the caller waits for, by the number of its question.
  private var number = 0
  private var waiting: CompletableDeferred<JSONObject>? = null

  init { start() }

  @SuppressLint("SetJavaScriptEnabled")
  private fun start() {
    if (alone) WebViewCompat.setProfile(view, "diagrams")
    view.settings.apply {
      allowFileAccess = false
      allowContentAccess = false
      blockNetworkLoads = true
      cacheMode = WebSettings.LOAD_NO_CACHE
      javaScriptEnabled = true
      domStorageEnabled = false
      setGeolocationEnabled(false)
      setSupportMultipleWindows(true)
      textZoom = 100
    }
    // Some charts are as wide as the page they are on.
    val density = view.resources.displayMetrics.density
    view.layout(0, 0, (640 * density).roundToInt(), (800 * density).roundToInt())
    view.webViewClient = object : WebViewClient() {
      // Only the page below opens.
      override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest) = true
      override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse {
        val url = r.url.toString()
        return when {
          r.method == "GET" && r.isForMainFrame && url == "$origin/" -> serve("text/html", page.toByteArray())
          r.method == "GET" && url == "$origin/mermaid.js" -> serve("text/javascript", library)
          r.method == "GET" && url == "$origin/plugins.js" -> serve("text/javascript", plugins())
          r.method == "GET" && url == "$origin/draw.js" -> serve("text/javascript", script.toByteArray())
          else -> WebResourceResponse("text/plain", "utf-8", 403, "Denied", emptyMap(), byteArrayOf().inputStream())
        }
      }
      override fun onPageFinished(v: WebView, url: String) {
        if (url != "$origin/" || ready.isCompleted) return
        // The only way out of the page. It carries text, and nothing in the page can call the app.
        val (own, other) = v.createWebMessageChannel()
        own.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
          override fun onMessage(port: WebMessagePort, message: WebMessage) = receive(message.data)
        }, Handler(Looper.getMainLooper()))
        v.postWebMessage(WebMessage("", arrayOf(other)), Uri.parse(origin))
        ready.complete(own)
      }
      override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail): Boolean {
        ended.complete(Unit)
        gone(this@Browser)
        return true
      }
    }
    view.loadUrl("$origin/")
  }

  private fun serve(type: String, bytes: ByteArray) = WebResourceResponse(type, "utf-8", 200, "OK", mapOf(
    "Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff",
    // The styles of a diagram are inline. No script but these three files runs, and nothing else can be loaded.
    "Content-Security-Policy" to "default-src 'none'; script-src $origin/mermaid.js $origin/draw.js $origin/plugins.js; style-src 'unsafe-inline'; " +
      "img-src data:; font-src data:; base-uri 'none'; form-action 'none'"), bytes.inputStream())

  private fun receive(data: String?) {
    val answer = runCatching { JSONObject(data ?: "") }.getOrNull() ?: return
    if (answer.optInt("id") != number) return
    if (answer.has("error")) waiting?.completeExceptionally(DiagramFailure(DiagramProblem.INVALID))
    else waiting?.complete(answer)
  }

  // The text of the note is data, never a part of the script.
  suspend fun draw(source: String, dark: Boolean): JSONObject {
    val port = ready.await()
    val answer = CompletableDeferred<JSONObject>()
    waiting = answer
    port.postMessage(WebMessage(JSONObject().put("id", ++number).put("source", source).put("dark", dark).toString()))
    return answer.await()
  }

  // Ends a script that does not end. The next view must not join a process that still stops, so this waits for it.
  suspend fun stop() {
    if (alone && view.webViewRenderProcess?.terminate() == true) withTimeoutOrNull(3000) { ended.await() }
  }

  // A web view that closes answers nothing, so closing answers here.
  fun close() {
    val failure = DiagramFailure(DiagramProblem.UNAVAILABLE)
    ready.completeExceptionally(failure)
    waiting?.completeExceptionally(failure)
    view.destroy()
  }

  private companion object {
    const val page = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>html,body{margin:0;background:transparent;font-family:sans-serif}</style></head>
      <body><script src="/mermaid.js"></script><script src="/draw.js"></script></body></html>"""
    // These started from the settings of Baalda. A diagram cannot change those that are listed as secure.
    const val script = """
      const draw = async ({ source, dark }) => {
        mermaid.initialize({
          startOnLoad: false, securityLevel: 'strict', fontFamily: 'sans-serif',
          // The colors and curved lines that Mermaid had before version 13. Only the lines of an ER diagram are always straight.
          theme: dark ? 'classic-dark' : 'classic', curve: 'basis',
          // A plan in the colors of the theme hides a milestone in the light, and its days off shine in the dark.
          themeVariables: dark
            ? { taskBkgColor: '#595c5c', taskBorderColor: '#ffffff', activeTaskBkgColor: '#3b6a94', activeTaskBorderColor: '#ffffff',
                excludeBkgColor: '#48484a' }
            : { taskBkgColor: '#656bc9', taskBorderColor: '#534fbc', taskTextColor: 'white', activeTaskBkgColor: '#bfc7ff',
                activeTaskBorderColor: '#534fbc' },
          // Boxes as wide as their text, and a plan as wide as the page. Wider ones would be small on a phone.
          flowchart: { minNodeWidth: 0, wrappingWidth: 200 },
          state: { minNodeWidth: 0, wrappingWidth: 200 }, gantt: { useWidth: 640 },
          // Plain colors, because an older web view does not know the newest CSS.
          output: { cssVariables: false },
          // Mermaid itself protects the other settings that matter.
          secure: ['theme', 'themeVariables', 'fontFamily'],
        });
        // Formulas and the hand-drawn look have a file of their own, because few diagrams need it.
        if (/\$\$|handDrawn/.test(source)) await import('/plugins.js');
        // Mermaid shows the tags that it does not draw, and the names of icons, as they are written. Tags around text leave
        // the text, and a block has its own line. A tag or an icon that is all a label has stays, because it is the label.
        const says = text => /[\u0003\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text.replace(/\u0002\d+\u0002|<[^<>]*>/g, ''));
        const words = (label, markdown) => {
          // What is in a link is an address, and what is in a formula is no markup.
          const held = [];
          let text = label.replace(/[\u0001-\u0003]/g, '').replace(/\$\$[^]*?\$\$|<a\s(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi, part => {
            const mark = part[0] === '$' ? '\u0003' : '\u0002';
            return mark + (held.push(part) - 1) + mark;
          }), before;
          for (let depth = 0; depth < 9 && before !== text; depth++) {
            before = text;
            text = text.replace(
              /<(span|small|big|font|code|mark|kbd|tt|var|samp|label|td|th|div|p|center|section|h[1-6]|ul|ol|li|pre|blockquote|table|thead|tbody|tr)(?:\s[^<>]*)?>((?:(?!<\1[\s>])[^])*?)<\/\1>/gi,
              (all, tag, inner) => !/[^\s\u0001]/.test(inner.replace(/<[^<>]*>/g, '')) ? all :
                /^t[dh]$/i.test(tag) ? inner + ' ' : /^(?:span|small|big|font|code|mark|kbd|tt|var|samp|label)$/i.test(tag) ? inner : '\u0001' + inner.trim() + '\u0001');
          }
          // A paragraph or an item of a list needs no end. After a slash or an equals sign it is a name, as in "/users/<p>".
          text = text.replace(/(?<=^|[^\s/=:<>]\s{0,3})<(?:p|li)>(?=[\p{L}\p{N}])/gu, '\u0001');
          const bare = text.replace(/<!--[^<>]*-->|<img(?:[\s/][^<>]*)?>/gi, '').replace(/<hr(?:[\s/][^<>]*)?>/gi, '\u0001');
          text = (says(bare) ? bare : text).replace(/\u0001[\u0001\s]*/g, (run, at, all) => {
            const before = all.slice(0, at), after = all.slice(at + run.length);
            if (!before || !after || /<br\s*\/?>\s*$/i.test(before.slice(-9)) || /^<br[\s/>]/i.test(after)) return '';
            // Bold text ends with its line, so a block inside it stays on the line.
            const line = [before.split(/<br\s*\/?>|\n/i).pop(), after.split(/<br\s*\/?>|\n/i)[0]];
            const bold = markdown && line.every(part => part.split('**').length % 2 === 0);
            return !bold ? '<br>' : before.endsWith('**') || after.startsWith('**') ? '' : ' ';
          });
          const named = text.replace(/(?<![a-z\d_])(\*{0,2})fa[a-z]?:fa-[\w-]+(?![\w-]|\]\()\1(?:[ \t]|<br\s*\/?>)?/gi, '');
          return (says(named) ? named : text).replace(/[\u0002\u0003](\d+)[\u0002\u0003]/g, (mark, at) => held[at]);
        };
        // The labels are cleaned when the diagram is read, because in its source the same text can mean a shape or an arrow.
        // A sequence diagram often names tags, so its text stays as it is written.
        await mermaid.registerPlugins([...(globalThis.plugins ?? []), { kind: 'extension', id: 'labels', label: { box(label, request, { inline, diagram }) {
          // Mermaid asks this for each label right before it reads the label.
          inline.markdown = request.markup === 'markdown';
          if (inline.cleans || diagram === 'sequence') return;
          const { extract } = inline;
          inline.cleans = true;
          inline.extract = (raw, ...rest) => {
            const source = words(raw, inline.markdown);
            return extract(source, ...rest) ?? (source === raw ? undefined : { source, boxes: [] });
          };
        } } }]);
        document.body.replaceChildren();
        const { svg } = await mermaid.render('diagram', source.replace(/^[ \t]*::icon\([^()\n]*\)[ \t]*$/gm, ''));
        document.body.innerHTML = svg;
        const drawing = document.body.querySelector('svg');
        const box = drawing.viewBox.baseVal;
        const width = Math.ceil(box?.width || drawing.getBoundingClientRect().width);
        const height = Math.ceil(box?.height || drawing.getBoundingClientRect().height);
        if (!(width >= 1 && height >= 1 && width <= 14400 && height <= 14400)) throw new Error();
        drawing.style.cssText += ';display:block;max-width:none';
        // The largest picture that a screen can show, up to four pixels for each point.
        const scale = Math.min(4, 4096 / width, 4096 / height, Math.sqrt(10e6 / (width * height)));
        drawing.setAttribute('width', width * scale);
        drawing.setAttribute('height', height * scale);
        const image = new Image();
        await new Promise((done, failed) => {
          image.onload = done;
          image.onerror = failed;
          image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(drawing));
        });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        const title = drawing.querySelector(':scope > title')?.textContent ?? '';
        document.body.replaceChildren();
        return { width, height, title, picture: canvas.toDataURL('image/png') };
      };
      addEventListener('message', event => {
        const port = event.ports[0];
        let last = Promise.resolve();
        port.onmessage = ({ data }) => {
          const { id, ...question } = JSON.parse(data);
          last = last.then(() => draw(question)).then(answer => ({ id, ...answer }), () => ({ id, error: true }))
            .then(answer => port.postMessage(JSON.stringify(answer)));
        };
      }, { once: true });
      """
  }
}
