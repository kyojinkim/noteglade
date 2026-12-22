package io.github.noteglade.reader

import kotlin.math.min

// Image uses ContentScale.Fit before the graphics layer applies zoom.
// An axis with unused space stays centered, even when the other axis can pan.
internal class PanBounds(width: Int, height: Int, imageWidth: Int, imageHeight: Int, zoom: Float) {
  private val fit = min(width.toFloat() / imageWidth, height.toFloat() / imageHeight)
  val x = ((imageWidth * fit * zoom - width) / 2).coerceAtLeast(0f)
  val y = ((imageHeight * fit * zoom - height) / 2).coerceAtLeast(0f)
}
