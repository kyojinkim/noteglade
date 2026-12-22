package io.github.noteglade.dashboard

import android.content.Context
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class DashboardModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DashboardView")
    Constant("runtimeDigest") {
      val ctx = requireNotNull(appContext.reactContext)
      sha(("android-1" + relay + ctx.script("host") + ctx.script("viewport") + ctx.script("sdk")).toByteArray())
    }
    View(DashboardSurface::class) {
      Events("onCommand","onResource","onCancel","onFailure","onPosition")
      Prop("html") { v: DashboardSurface, s: String -> v.html = s }
      Prop("path") { v: DashboardSurface, s: String -> v.path = s }
      Prop("fit") { v: DashboardSurface, b: Boolean -> v.fit = b }
      Prop("topInset") { v: DashboardSurface, n: Double -> v.topEdge = n }
      Prop("bottomInset") { v: DashboardSurface, n: Double -> v.bottomEdge = n }
      Prop("startAt") { v: DashboardSurface, n: Double -> v.startAt = n }
      OnViewDidUpdateProps { v: DashboardSurface -> v.update() }
      AsyncFunction("reply") { v: DashboardSurface, id: String, json: String -> v.reply(id,json) }
      AsyncFunction("supply") { v: DashboardSurface, id: String, mime: String, data: String -> v.supply(id,mime,data) }
      OnViewDestroys { v: DashboardSurface -> v.close() }
    }
  }
}

class DashboardSurface(context: Context, appContext: AppContext) : ExpoView(context,appContext), DashboardHost {
  override val shouldUseAndroidLayout = true
  private val onCommand by EventDispatcher()
  private val onResource by EventDispatcher()
  private val onCancel by EventDispatcher()
  private val onFailure by EventDispatcher()
  private val onPosition by EventDispatcher()
  var html = ""
  var path = ""
  var fit = true
  var topEdge = 0.0
  var bottomEdge = 0.0
  var startAt = 0.0
  private var closed = false
  private var browser: DashboardBrowser? = null
  override fun command(id: String, request: String) = onCommand(mapOf("id" to id,"request" to request))
  override fun resource(id: String, path: String) = onResource(mapOf("id" to id,"path" to path))
  override fun cancel(id: String) = onCancel(mapOf("id" to id))
  override fun position(y: Double) = onPosition(mapOf("y" to y))
  override fun failed() {
    if (!closed) onFailure(mapOf("message" to "Dashboard isolation unavailable."))
    close()
  }
  fun close() {
    closed = true
    browser?.let { removeView(it.view); it.close() }
    browser = null
  }
  fun reply(id: String, json: String) { browser?.reply(id,json) }
  fun supply(id: String, mime: String, data: String) { browser?.supply(id,mime,data) }
  fun update() {
    if (closed) return
    browser?.let {
      if (path != it.path || html != it.html) return failed()
      it.adjust(fit,topEdge,bottomEdge)
      return
    }
    val made = DashboardBrowser.open(context,html,path,fit,topEdge,bottomEdge,startAt,this) ?: return failed()
    browser = made
    addView(made.view,LayoutParams(LayoutParams.MATCH_PARENT,LayoutParams.MATCH_PARENT))
    made.load()
  }
}
