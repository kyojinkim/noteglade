package io.github.noteglade.reader

import android.content.Context
import androidx.compose.runtime.*
import androidx.compose.ui.platform.ComposeView
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONObject

class ReaderIOModule : Module() {
  private val downloads = Downloads()
  private val ctx get() = requireNotNull(appContext.reactContext)
  override fun definition() = ModuleDefinition {
    Name("ReaderIO")
    Constant("longNoteAssets") { true }
    AsyncFunction("offline") { input: String -> storing { OfflineStore.run(ctx, input) } }
    AsyncFunction("readOwed") { -> OfflineOwed.read(ctx) }
    AsyncFunction("writeOwed") { text: String -> storing { OfflineOwed.write(ctx, text) } }
    Function("prepareDownload") { input: String -> downloads.prepare(JSONObject(input)) }
    AsyncFunction("download") Coroutine { id: String -> downloads.fetch(ctx, id) }
    OnDestroy { downloads.cancelAll() }
    Function("cancel") { id: String -> downloads.cancel(id) }
    AsyncFunction("clear") { downloads.cancelAll(); MediaFiles.dir(ctx).listFiles()?.forEach { it.delete() }; Unit }
    AsyncFunction("discard") { id: String -> MediaFiles.file(ctx, id).delete(); Unit }
    AsyncFunction("readAsset") { id: String -> MediaFiles.read(ctx, id) }
    AsyncFunction("thumbnail") { id: String -> thumbnail(ctx, id) }
    View(ReaderSymbolView::class) {
      Prop("name") { view: ReaderSymbolView, name: String -> view.symbol = name }
      Prop("ink") { view: ReaderSymbolView, ink: String -> view.ink = Color(android.graphics.Color.parseColor(ink)) }
    }
    View(ReaderMediaView::class) {
      Events("onViewportChange")
      Prop("handle") { v: ReaderMediaView, id: String -> v.handle = id }
      Prop("topInset") { v: ReaderMediaView, inset: Float -> v.inset = inset }
      AsyncFunction("showPage") { v: ReaderMediaView, page: Int -> v.index = page - 1 }
      AsyncFunction("setZoom") { v: ReaderMediaView, scale: Float -> v.zoom = scale.coerceIn(1f, 5f) }
    }
    View(ReaderScreenView::class) {
      Events("onScreenAction")
      Prop("blocks") { view: ReaderScreenView, value: String -> view.blocks = org.json.JSONArray(value) }
      Prop("page") { view: ReaderScreenView, value: String -> view.page = JSONObject(value) }
    }
  }
}

typealias Send = (String, String, String) -> Unit

class ReaderSymbolView(context: Context, appContext: AppContext) : ComposeHost(context, appContext) {
  var symbol by mutableStateOf("")
  var ink by mutableStateOf(Color.Unspecified)

  init {
    mount {
      if (symbol.isNotEmpty() && ink != Color.Unspecified) {
        Glyph(symbol, ink, modifier = Modifier.fillMaxSize())
      }
    }
  }
}

class ReaderScreenView(context: Context, appContext: AppContext) : ComposeHost(context, appContext) {
  private val onScreenAction by EventDispatcher()
  var page by mutableStateOf(JSONObject())
  var blocks by mutableStateOf(org.json.JSONArray())

  init {
    mount {
        ReaderScreen(page, page.optJSONArray("blocks") ?: blocks) { action, value, detail ->
          onScreenAction(mapOf("action" to action, "value" to value, "detail" to detail))
        }
    }
  }
}


open class ComposeHost(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  // Fabric measures modal children before attachment. Expo can also post a
  // final layout after dismissal. Neither has a window for Compose yet.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    if (isAttachedToWindow) super.onMeasure(widthMeasureSpec,heightMeasureSpec)
    else setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec),MeasureSpec.getSize(heightMeasureSpec))
  }
  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    requestLayout()
  }
  protected fun mount(content: @Composable () -> Unit) {
    addView(ComposeView(context).apply { setContent(content) },
      LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }
}
