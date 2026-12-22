package io.github.noteglade.dashboard

import android.content.Context
import android.net.Uri
import android.util.Base64
import android.webkit.*
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.*

internal fun Context.script(name: String) = assets.open("$name.js").bufferedReader().use { it.readText() }
internal fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
internal const val relay = """
const replies = new Map();
let seq = 0;
window.webkit = {messageHandlers:{vaultRelay:{postMessage: data => new Promise(resolve => {
  const id = String(++seq);
  replies.set(id,resolve);
  nativeRelay.postMessage(JSON.stringify({id,...data}));
})}}};
window.finishRequest = (id,value) => { replies.get(id)?.(value); replies.delete(id); };
"""
private fun valid(part: String) = part.isNotEmpty() && part != "." && part != ".." &&
  part.none { it == '/' || it == '\\' || it.isISOControl() }

// What a page asks of the app. Every call arrives on the main thread.
internal interface DashboardHost {
  fun command(id: String, request: String)
  fun resource(id: String, path: String)
  fun cancel(id: String)
  fun position(y: Double)
  fun failed()
}

// The isolated WebView of one page. It has no React or Expo types, so a test can run it.
internal class DashboardBrowser private constructor(val view: WebView, val html: String, val path: String,
    private val host: DashboardHost) {
  private val origin = "https://" + UUID.randomUUID() + ".invalid"
  private val prefix = "/__baalda/vault/" + UUID.randomUUID() + "/"
  private val capability = UUID.randomUUID().toString()
  private val assets = ConcurrentHashMap<String,ArrayBlockingQueue<Pair<String,String>>>()
  private val commands = mutableSetOf<String>()
  @Volatile private var verified = false
  @Volatile private var closed = false
  fun close() {
    closed = true
    assets.values.forEach { it.offer("" to "") }
    view.destroy()
  }
  fun reply(id: String, json: String) {
    if (commands.remove(id)) view.evaluateJavascript("finishRequest(" + JSONObject.quote(id) + "," + JSONObject.quote(json) + ")",null)
  }
  fun supply(id: String, mime: String, data: String) {
    assets[id]?.offer(mime to data)
  }
  fun adjust(fit: Boolean, topEdge: Double, bottomEdge: Double) {
    view.evaluateJavascript("window.setVaultFit?.($fit);window.setVaultInsets?.($topEdge,$bottomEdge)",null)
  }
  @android.annotation.SuppressLint("SetJavaScriptEnabled")
  private fun start(fit: Boolean, topEdge: Double, bottomEdge: Double, startAt: Double) {
    val page = prefix + path.split('/').joinToString("/") { Uri.encode(it) }
    view.settings.apply {
      allowFileAccess = false
      allowContentAccess = false
      blockNetworkLoads = true
      cacheMode = WebSettings.LOAD_NO_CACHE
      javaScriptEnabled = true
      domStorageEnabled = false
      setSupportMultipleWindows(true)
    }
    WebViewCompat.addWebMessageListener(view,"nativeRelay",setOf(origin)) { _,message,source,main,_ ->
      if (closed || !main || source.toString().trimEnd('/') != origin) return@addWebMessageListener
      val data = runCatching { JSONObject(message.data ?: "") }.getOrNull() ?: return@addWebMessageListener
      if (data.optString("capability") != capability) return@addWebMessageListener
      if (verified && data.has("y")) {
        val y = data.optDouble("y")
        if (y.isFinite() && y >= 0) host.position(y)
        return@addWebMessageListener
      }
      val id = data.optString("id")
      if (commands.size >= 36 || !commands.add(id)) return@addWebMessageListener
      if (!verified && data.optBoolean("check")) {
        verified = true
        reply(id,origin + page)
      } else if (verified && data.has("request")) host.command(id,data.getString("request"))
      else reply(id,"{}")
    }
    val guard = view.context.script("viewport") + "($topEdge,$bottomEdge);" + """
      if (self !== top && location.pathname !== '/check') {
        addEventListener('load',()=>scrollTo(0,$startAt));
        addEventListener('scroll',()=>parent.postMessage({scrollY:scrollY},'*'));
      }
    """
    WebViewCompat.addDocumentStartJavaScript(view,guard,setOf("*"))
    val wrapper = """<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>body{margin:0;overflow:hidden}iframe{border:0;position:absolute;inset:0;width:100%;height:100%;transform-origin:0 0}</style>
      <iframe id="page" sandbox="allow-scripts" referrerpolicy="no-referrer" src="/check"></iframe>
      <script>$relay
      addEventListener('message',e=>{
        if(e.isTrusted && e.source===document.getElementById('page').contentWindow && e.origin==='null' && Number.isFinite(e.data?.scrollY))
          nativeRelay.postMessage(JSON.stringify({capability:'$capability',y:e.data.scrollY}));
      });
      ${view.context.script("host")}('$capability',$fit,$topEdge,$bottomEdge);
      </script>"""
    val probe = """<!doctype html><script>
      function denied(f){try{f();return false}catch{return true}}
      const safe = self.origin==='null' && !self.nativeRelay && !self.fetch && !self.WebSocket &&
        !self.RTCPeerConnection && denied(()=>localStorage) && denied(()=>Function('return true')());
      parent.postMessage({channel:'vault.check',safe},'*');
      </script>"""
    val guest = "sandbox allow-scripts; default-src 'none'; base-uri 'none'; script-src 'unsafe-inline' $origin; style-src 'unsafe-inline' $origin; img-src data: $origin; font-src data: $origin; form-action 'none'; frame-src 'none'; worker-src 'none'; connect-src 'none'"
    view.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean =
        r.isForMainFrame || r.url.toString() !in listOf("$origin/check",origin + page)
      override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse {
        val uri = r.url
        val route = uri.encodedPath.orEmpty()
        fun reject() = WebResourceResponse("text/plain","utf-8",403,"Denied",emptyMap(),byteArrayOf().inputStream())
        fun serve(type: String, bytes: ByteArray, policy: String = "default-src 'none'; sandbox") =
          WebResourceResponse(type,"utf-8",200,"OK",mapOf("Cache-Control" to "no-store","Access-Control-Allow-Origin" to "*",
            "X-Content-Type-Options" to "nosniff","Content-Security-Policy" to policy),bytes.inputStream())
        if (closed || r.method != "GET" || uri.scheme != "https" || uri.encodedAuthority != origin.removePrefix("https://") ||
          uri.toString().length > 8192) return reject()
        if (r.isForMainFrame) return if (route == "/host" && !verified) serve("text/html",wrapper.toByteArray(),
          "default-src 'none'; frame-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'") else reject()
        if (!verified) return if (route == "/check") serve("text/html",probe.toByteArray(),guest) else reject()
        if (route == page) return serve("text/html",html.toByteArray(),guest)
        if (route == "/__baalda/sdk.js") return serve("text/javascript",view.context.script("sdk").toByteArray())
        if (!route.startsWith(prefix) || assets.size >= 32) return reject()
        val parts = route.removePrefix(prefix).split('/').map { Uri.decode(it) }
        if (!parts.all(::valid)) return reject()
        val id = UUID.randomUUID().toString()
        val queue = ArrayBlockingQueue<Pair<String,String>>(1)
        assets[id] = queue
        view.post { if (!closed && assets.containsKey(id)) host.resource(id,parts.joinToString("/")) }
        try {
          val result = queue.poll(30,TimeUnit.SECONDS) ?: run { view.post { if (!closed) host.cancel(id) }; return reject() }
          if (result.first.isBlank() || result.second.length > 11200000) return reject()
          return serve(result.first,Base64.decode(result.second,Base64.DEFAULT))
        } catch (_: Exception) { return reject() } finally { assets.remove(id) }
      }
    }
  }
  fun load() {
    view.loadUrl("$origin/host")
    view.postDelayed({ if (!verified && !closed) host.failed() },10000)
  }
  companion object {
    // Null when this WebView cannot isolate the page or the path is not a plain relative path.
    fun open(context: Context, html: String, path: String, fit: Boolean, topEdge: Double, bottomEdge: Double,
        startAt: Double, host: DashboardHost): DashboardBrowser? {
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) ||
        !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
        path.toByteArray().size > 4096 || !path.split('/').all(::valid)) return null
      return DashboardBrowser(WebView(context),html,path,host).apply { start(fit,topEdge,bottomEdge,startAt) }
    }
  }
}
