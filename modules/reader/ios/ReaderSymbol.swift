import ExpoModulesCore
import UIKit

// A system symbol for the few React views that sit over a web page.
final class ReaderSymbolView: ExpoView {
  private let image = UIImageView()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    image.contentMode = .scaleAspectFit
    image.preferredSymbolConfiguration = UIImage.SymbolConfiguration(weight: .medium)
    // The text beside the symbol says the same thing.
    isAccessibilityElement = false
    addSubview(image)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    image.frame = bounds
  }

  func show(_ name: String) { image.image = UIImage(systemName: name) }
  func tint(_ color: UIColor?) { image.tintColor = color }
}
