import ExpoModulesCore
import PDFKit
import UIKit
import ImageIO

final class ReaderMediaView: ExpoView, UIScrollViewDelegate, PDFViewDelegate {
  let onViewportChange = EventDispatcher()
  private var media: UIView?
  private var current: String?
  private let picture = UIImageView()
  private var lastSize = CGSize.zero
  private var lastInset: CGFloat = 0
  // The title overlaps this much of the content until it scrolls or zooms.
  var topInset: CGFloat = 0 { didSet { if oldValue != topInset { setNeedsLayout() } } }
  private var metadata = ""
  private var lastPage = 0
  private var lastZoom = 0

  func show(_ handle: String) {
    guard handle != current else { return }
    current = handle
    NotificationCenter.default.removeObserver(self, name: .PDFViewPageChanged, object: media)
    NotificationCenter.default.removeObserver(self, name: .PDFViewScaleChanged, object: media)
    (media as? PDFView)?.document = nil
    media?.removeFromSuperview()
    media = nil
    picture.image = nil
    lastSize = .zero
    lastPage = 0
    lastZoom = 0
    metadata = ""
    guard let url = MediaFiles.location(handle) else { return }
    if let source = CGImageSourceCreateWithURL(url as CFURL, nil),
       CGImageSourceGetType(source) as String? != "com.adobe.pdf",
       let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
         kCGImageSourceCreateThumbnailFromImageAlways: true,
         kCGImageSourceCreateThumbnailWithTransform: true,
         kCGImageSourceThumbnailMaxPixelSize: 2400
       ] as CFDictionary) {
      if let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
         let width = props[kCGImagePropertyPixelWidth] as? Int,
         let height = props[kCGImagePropertyPixelHeight] as? Int {
        let rotated = (props[kCGImagePropertyOrientation] as? Int ?? 1) >= 5
        metadata = "\(rotated ? height : width) × \(rotated ? width : height) px"
      }
      let scroll = UIScrollView()
      picture.image = UIImage(cgImage: thumbnail)
      picture.contentMode = .scaleAspectFit
      scroll.addSubview(picture)
      scroll.delegate = self
      scroll.maximumZoomScale = 5
      scroll.contentInsetAdjustmentBehavior = .never
      let tap = UITapGestureRecognizer(target: self, action: #selector(toggleZoom(_:)))
      tap.numberOfTapsRequired = 2
      scroll.addGestureRecognizer(tap)
      media = scroll
    } else {
      let pdf = PDFView()
      pdf.delegate = self
      pdf.document = PDFDocument(url: url)
      pdf.displayMode = .singlePageContinuous
      pdf.autoScales = true
      media = pdf
      for name in [Notification.Name.PDFViewPageChanged, .PDFViewScaleChanged] {
        NotificationCenter.default.addObserver(self, selector: #selector(pdfChanged(_:)), name: name, object: pdf)
      }
    }
    if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize {
      if !metadata.isEmpty { metadata += " · " }
      metadata += ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file)
    }
    if let media { addSubview(media) }
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.size != lastSize || topInset != lastInset, !bounds.isEmpty else { return }
    let previous = lastInset
    lastSize = bounds.size
    lastInset = topInset
    if let scroll = media as? UIScrollView {
      // Restore the same point when expanding the picture or rotating the phone.
      let scale = scroll.zoomScale
      let area = CGSize(width: bounds.width, height: max(1, bounds.height - topInset))
      let center = scroll.convert(CGPoint(x: scroll.bounds.midX, y: scroll.bounds.midY + previous / 2), to: picture)
      let x = picture.bounds.width > 0 ? center.x / picture.bounds.width : 0.5
      let y = picture.bounds.height > 0 ? center.y / picture.bounds.height : 0.5
      scroll.zoomScale = 1
      scroll.frame = bounds
      scroll.contentInset.top = topInset
      scroll.verticalScrollIndicatorInsets.top = topInset
      picture.frame = CGRect(origin: .zero, size: area)
      scroll.contentSize = area
      scroll.contentOffset = CGPoint(x: 0, y: -topInset)
      if scale > 1 {
        scroll.zoomScale = scale
        scroll.contentOffset = CGPoint(
          x: max(0, min(area.width * (scale - 1), area.width * (x * scale - 0.5))),
          y: max(0, min(area.height * (scale - 1), area.height * (y * scale - 0.5))) - topInset
        )
      }
    } else if let pdf = media as? PDFView {
      pdf.frame = bounds
      pdf.layoutIfNeeded()
      if let scroll = pages(in: pdf) {
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.contentInset.top = topInset
        scroll.verticalScrollIndicatorInsets.top = topInset
        if lastPage == 0, let first = pdf.document?.page(at: 0) {
          align(first, in: pdf)
        } else {
          scroll.contentOffset.y -= topInset - previous
        }
      }
    }
    emitViewport()
  }

  @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
    guard let scroll = media as? UIScrollView else { return }
    if scroll.zoomScale > 1.01 { scroll.setZoomScale(1, animated: true); return }
    let hit = tap.location(in: picture)
    let width = bounds.width / 2
    let height = (bounds.height - topInset) / 2
    scroll.zoom(to: CGRect(x: hit.x - width / 2, y: hit.y - height / 2, width: width, height: height), animated: true)
  }

  func setZoom(_ requested: Double) {
    guard requested.isFinite else { return }
    let value = CGFloat(min(5, max(1, requested)))
    if let scroll = media as? UIScrollView {
      scroll.setZoomScale(value, animated: true)
    } else if let pdf = media as? PDFView, pdf.scaleFactorForSizeToFit > 0 {
      pdf.autoScales = value == 1
      pdf.scaleFactor = min(pdf.maxScaleFactor, max(pdf.minScaleFactor, pdf.scaleFactorForSizeToFit * value))
    }
  }

  func showPage(_ number: Int) {
    guard let pdf = media as? PDFView, let document = pdf.document,
          number > 0, number <= document.pageCount, let page = document.page(at: number - 1) else { return }
    pdf.go(to: page)
    align(page, in: pdf)
  }

  private func pages(in view: UIView) -> UIScrollView? {
    for child in view.subviews {
      if let found = child as? UIScrollView ?? pages(in: child) { return found }
    }
    return nil
  }

  // PDFKit places a page at the top of its view, which the title covers.
  private func align(_ page: PDFPage, in pdf: PDFView) {
    guard let scroll = pages(in: pdf) else { return }
    let top = pdf.convert(page.bounds(for: pdf.displayBox), from: page).minY
    let end = max(-topInset, scroll.contentSize.height - scroll.bounds.height)
    scroll.contentOffset.y = min(end, max(-topInset, scroll.contentOffset.y + top - topInset))
  }

  @objc private func pdfChanged(_ notification: Notification) { emitViewport() }

  // Send only display information, never the local URL or the document text.
  private func emitViewport() {
    guard let media, !bounds.isEmpty else { return }
    var page = 0, pages = 0
    var scale = (media as? UIScrollView)?.zoomScale ?? 1
    if let pdf = media as? PDFView, let document = pdf.document {
      pages = document.pageCount
      if let current = pdf.currentPage, case let index = document.index(for: current), index < pages {
        page = index + 1
      } else { page = 1 }
      let fit = pdf.scaleFactorForSizeToFit
      if fit > 0 { scale = pdf.scaleFactor / fit }
    }
    guard scale.isFinite else { return }
    let percent = Int((min(100, max(0.01, scale)) * 100).rounded())
    guard page != lastPage || percent != lastZoom else { return }
    lastPage = page
    lastZoom = percent
    onViewportChange(["page": page, "pages": pages, "percent": percent, "metadata": metadata])
  }

  func scrollViewDidZoom(_ scrollView: UIScrollView) { emitViewport() }
  func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
  func pdfViewWillClick(onLink sender: PDFView, with url: URL) {}
}
