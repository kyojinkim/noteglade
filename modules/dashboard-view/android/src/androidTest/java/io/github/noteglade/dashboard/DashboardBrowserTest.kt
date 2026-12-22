package io.github.noteglade.dashboard

import android.app.Activity
import android.content.Intent
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

// From mobile/android, with an emulator or a phone connected: ./gradlew :dashboard-view:connectedDebugAndroidTest
// Runs the app's WebView settings, request filter, relay and SDK in a real WebView.
// The only document and assets are synthetic, in-memory fixtures.
@RunWith(AndroidJUnit4::class)
class DashboardBrowserTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val html = """
    <!doctype html>
    <script src="/__baalda/sdk.js"></script>
    <script src="local.js"></script>
    <script src="data:text/javascript,window.stray%3Dtrue"></script>
    <link rel="stylesheet" href="../colors.css">
    <img src="missing.png"><img src="a%2fb.png"><img src="a%5cb.png"><img src="../../../outside.png">
    <img src="https://example.com/remote.png">
    <button id="tap" onclick="this.textContent='Done'">Press</button>
    <script>window.noBrowserOpen = !window.open;</script>
    <script>
      function open(note) { return note.id; }
      window.definedOpen = open({ id: 'note-id' }) === 'note-id';
    </script>
    <script>
      addEventListener('load', async () => {
        const info = await baalda.ready;
        const read = await baalda.notes.read('Example.md');
        const button = document.querySelector('#tap');
        button.click();
        const denied = f => { try { f(); return false } catch { return true } };
        await baalda.state.set('checks', {
          sdk: info.name === 'Fixture' && read === 'Approved',
          script: window.localScript === true,
          csp: !window.stray && denied(() => Function("return true")()),
          styles: getComputedStyle(document.body).color === 'rgb(12, 34, 56)',
          action: button.textContent === 'Done',
          storage: denied(() => localStorage) && denied(() => sessionStorage),
          sandbox: origin === 'null' && denied(() => parent.document),
          native: !window.nativeRelay && !window.webkit?.messageHandlers?.vaultRelay,
          network: !window.WebSocket && !window.RTCPeerConnection && !window.fetch && window.noBrowserOpen,
          localOpen: window.definedOpen === true,
        });
      });
    </script>
    """

  @Test fun aPageRunsIsolatedWithItsLocalFilesAndTheSdk() {
    val done = CountDownLatch(1)
    val received = Collections.synchronizedSet(mutableSetOf<String>())
    var checks: JSONObject? = null
    var problem: String? = null
    lateinit var browser: DashboardBrowser
    val host = object : DashboardHost {
      override fun command(id: String, request: String) {
        val data = JSONObject(request)
        when (data.optString("method")) {
          "vault.info" -> browser.reply(id, """{"result":{"name":"Fixture","theme":"light"}}""")
          "notes.read" -> browser.reply(id, if (data.optString("params") == "Example.md") """{"result":"Approved"}""" else """{"error":"Denied"}""")
          "state.get" -> browser.reply(id, """{"result":null}""")
          "state.set" -> {
            checks = data.getJSONObject("params").getJSONObject("value")
            browser.reply(id, """{"result":null}""")
            done.countDown()
          }
          else -> { problem = "Unexpected method in $request"; done.countDown() }
        }
      }
      override fun resource(id: String, path: String) {
        received.add(path)
        val (mime, text) = when (path) {
          "Zürich/local.js" -> "text/javascript" to "window.localScript = true;"
          "colors.css" -> "text/css" to "body {color: rgb(12, 34, 56)}"
          else -> "" to ""
        }
        browser.supply(id, mime, Base64.encodeToString(text.toByteArray(), Base64.NO_WRAP))
      }
      override fun cancel(id: String) {}
      override fun position(y: Double) {}
      override fun failed() { problem = "The WebView did not pass the isolation check"; done.countDown() }
    }
    val screen = instrumentation.startActivitySync(
      Intent(instrumentation.targetContext, Activity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    instrumentation.runOnMainSync {
      browser = DashboardBrowser.open(screen, html, "Zürich/Demo page.html", true, 0.0, 0.0, 0.0, host)!!
      screen.setContentView(browser.view)
      browser.load()
    }
    try {
      assertTrue("The page did not finish the checks", done.await(25, TimeUnit.SECONDS))
      assertNull(problem)
      val result = checks!!
      assertEquals(10, result.length())
      for (name in result.keys()) assertTrue("Failed $name in $result", result.getBoolean(name))
      assertEquals(setOf("Zürich/local.js", "colors.css", "Zürich/missing.png"), received.toSet())
    } finally {
      instrumentation.runOnMainSync { browser.close(); screen.finish() }
    }
  }

  @Test fun aPathThatIsNotPlainAndRelativeIsRefused() {
    val host = object : DashboardHost {
      override fun command(id: String, request: String) {}
      override fun resource(id: String, path: String) {}
      override fun cancel(id: String) {}
      override fun position(y: Double) {}
      override fun failed() {}
    }
    instrumentation.runOnMainSync {
      // A refusal below must come from the path, not from a WebView without the needed features.
      val plain = DashboardBrowser.open(instrumentation.targetContext, "<p>", "Folder/Page.html", true, 0.0, 0.0, 0.0, host)
      assertNotNull(plain)
      plain!!.close()
      for (path in listOf("", "/Page.html", "../Page.html", "a/../Page.html", "./Page.html", "a//Page.html", "a\\Page.html", "a\nb.html", "a/".repeat(2100) + "b"))
        assertNull(path, DashboardBrowser.open(instrumentation.targetContext, "<p>", path, true, 0.0, 0.0, 0.0, host))
    }
  }
}
