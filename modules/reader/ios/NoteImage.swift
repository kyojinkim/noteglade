import ImageIO
import SwiftUI

struct NoteImage: SwiftUI.View {
  let file: NotePage.File?
  let caption: String
  let linked: Bool
  let height: CGFloat
  let load: () -> Void
  let retry: () -> Void
  let open: () -> Void
  @State private var image: UIImage?
  @State private var unreadable = false

  var body: some SwiftUI.View {
    VStack(alignment: .leading, spacing: 8) {
      if let error = file?.error ?? (unreadable ? "This image couldn’t be displayed." : nil) {
        VStack(alignment: .leading, spacing: 10) {
          HStack {
            Label(error, systemImage: "photo").font(.subheadline).foregroundStyle(.secondary)
            Spacer()
            Button("Try again", action: retry).font(.subheadline)
          }
          // The link around the image still works when the image does not.
          if linked { Button("Open link", action: open).font(.subheadline) }
        }
        .padding(14).background(.fill.tertiary, in: .rect(cornerRadius: 12))
      } else if let image {
        Button(action: open) {
          Image(uiImage: image).resizable().scaledToFit()
            .frame(maxWidth: .infinity, maxHeight: height)
            .clipShape(.rect(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .accessibilityLabel((linked ? "Open link, " : "Enlarge ") + (caption.isEmpty ? "image" : caption))
        .accessibilityAddTraits(linked ? .isLink : [])
      } else {
        RoundedRectangle(cornerRadius: 12).fill(.fill.tertiary)
          .frame(height: min(200, height)).overlay { ProgressView() }
      }
      if !caption.isEmpty { Text(caption).font(.footnote).foregroundStyle(.secondary) }
    }
    .onAppear(perform: load)
    .task(id: file?.handle) {
      unreadable = false
      guard let handle = file?.handle else { image = nil; return }
      let decoded = await Task.detached(priority: .userInitiated) { Self.decode(handle) }.value
      guard !Task.isCancelled else { return }
      image = decoded
      unreadable = decoded == nil
    }
  }

  nonisolated private static func decode(_ handle: String) -> UIImage? {
    guard let url = MediaFiles.location(handle),
          let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 1400
          ] as CFDictionary) else { return nil }
    return UIImage(cgImage: image)
  }
}
