import SwiftUI

// The same confirm button closes both forms.
struct ConfirmBar: SwiftUI.View {
  let title: String
  let note: String
  let busy: Bool
  let action: () -> Void

  var body: some SwiftUI.View {
    VStack(spacing: 10) {
      Button(action: action) {
        ZStack {
          Text(title).fontWeight(.semibold).opacity(busy ? 0 : 1)
          if busy { ProgressView() }
        }.frame(maxWidth: .infinity, minHeight: 30)
      }
      .buttonStyle(.glassProminent).controlSize(.large).disabled(busy)
      .accessibilityLabel(title)
      Text(note).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
    }
    .padding(.horizontal, 20).padding(.vertical, 10)
    // Leave room for the form at the largest text sizes.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }
}

struct ErrorText: SwiftUI.View {
  let text: String
  var body: some SwiftUI.View {
    Label(text, systemImage: "exclamationmark.circle").foregroundStyle(.red).font(.subheadline)
  }
}
