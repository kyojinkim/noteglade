import SwiftUI

// A nested horizontal ScrollView makes SwiftUI lay out every row. Keep the
// vertical viewport of the note and move all columns together within it.
struct TablePan: ViewModifier {
  let contentWidth: CGFloat
  @State private var viewport: CGFloat = 0
  @State private var position: CGFloat = 0
  @State private var translation: CGFloat = 0
  @Environment(\.layoutDirection) private var direction

  func body(content: Content) -> some SwiftUI.View {
    let limit = max(0, contentWidth - viewport)
    let sign: CGFloat = direction == .rightToLeft ? 1 : -1
    let x = min(limit, max(0, position + sign * translation))
    content
      .offset(x: sign * x)
      .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
      .clipped()
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { viewport = $0 }
      .onChange(of: limit) { position = min(position, limit) }
      .gesture(HorizontalPan(enabled: limit > 0) { pan in
        switch pan.state {
        case .changed:
          translation = pan.translation(in: pan.view).x
        case .ended:
          let projected = pan.translation(in: pan.view).x + 0.15 * pan.velocity(in: pan.view).x
          withAnimation(.easeOut(duration: 0.2)) {
            position = min(limit, max(0, position + sign * projected))
            translation = 0
          }
        default: translation = 0
        }
      })
      .accessibilityScrollAction { edge in
        if edge == .leading { position = max(0, position - viewport) }
        if edge == .trailing { position = min(limit, position + viewport) }
      }
  }
}

// Decline vertical drags before recognition so the note can scroll normally.
private struct HorizontalPan: UIGestureRecognizerRepresentable {
  let enabled: Bool
  let action: (UIPanGestureRecognizer) -> Void

  final class Coordinator: NSObject, UIGestureRecognizerDelegate {
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
      guard let pan = gestureRecognizer as? UIPanGestureRecognizer else { return false }
      let velocity = pan.velocity(in: pan.view)
      return abs(velocity.x) > abs(velocity.y)
    }
  }

  func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

  func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
    let pan = UIPanGestureRecognizer()
    pan.delegate = context.coordinator
    pan.isEnabled = enabled
    return pan
  }

  func updateUIGestureRecognizer(_ pan: UIPanGestureRecognizer, context: Context) {
    pan.isEnabled = enabled
  }

  func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
    action(recognizer)
  }
}
