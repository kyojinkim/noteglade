import ExpoModulesCore
import SwiftUI
import UIKit

private enum NoteDecision: String {
  case allow, deny, dismiss
}

// Only the two display strings leave the reader. The page cannot present
// a sheet itself or deliver its own permission result.
final class ReaderConsentView: ReaderHostView {
  let onDecision = EventDispatcher()
  var document = ""
  var vault = ""
  private var answered = false

  override func content() -> AnyView {
    return AnyView(ConsentPresenter(document: document, vault: vault) { [weak self] decision in
      guard let self, !self.answered else { return }
      self.answered = true
      self.onDecision(["decision": decision.rawValue])
    })
  }
}

private struct ConsentPresenter: SwiftUI.View {
  let document: String
  let vault: String
  let decide: (NoteDecision) -> Void
  @State private var presented = false

  var body: some SwiftUI.View {
    Color.clear
      .onAppear { presented = true }
      // The host ignores the dismissal after an explicit tap.
      .sheet(isPresented: $presented, onDismiss: { decide(.dismiss) }) {
        ConsentSheet(document: document, vault: vault) { decision in
          decide(decision)
          presented = false
        }
      }
  }
}

private struct ConsentSheet: SwiftUI.View {
  let document: String
  let vault: String
  let answer: (NoteDecision) -> Void
  @State private var details: CGFloat = 400
  @State private var buttons: CGFloat = 140
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some SwiftUI.View {
    ScrollView {
      VStack(spacing: 22) {
        VStack(spacing: 8) {
          Image(systemName: "checkmark.shield.fill")
            .font(.system(size: 30, weight: .medium))
            .foregroundStyle(.white)
            .frame(width: 60, height: 60)
            .background(.tint, in: .rect(cornerRadius: 16))
            .padding(.bottom, 6)
            .accessibilityHidden(true)
          Text("Allow note access?")
            .font(.title2.bold())
            .accessibilityAddTraits(.isHeader)
          Text("**\(document)** wants to read your notes.")
            .font(.subheadline)
            .foregroundStyle(Color(uiColor: .secondaryLabel))
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, 12)

        VStack(spacing: 0) {
          row("eye", "Reads any note you can open", "In \(vault). It can’t edit notes.")
          row("arrow.down.circle", "May download up to 100 notes",
              "Filters use Markdown notes from this folder and its subfolders. They aren’t saved.")
          row("clock.arrow.circlepath", "Remembered on this iPhone",
              "Until the HTML or scripts change. You can revoke it in Settings under Dashboard access.")
        }
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: 24))
      }
      .padding(.horizontal, 20)
      .padding(.top, 34)
      .padding(.bottom, 14)
      .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { details = $0 }
    }
    .scrollBounceBehavior(.basedOnSize)
    .safeAreaBar(edge: .bottom, spacing: 0) {
      VStack(spacing: 10) {
        Button { answer(.allow) } label: {
          Text("Allow reading").fontWeight(.semibold).frame(maxWidth: .infinity, minHeight: 30)
        }.buttonStyle(.glassProminent)
        Button(role: .cancel) { answer(.deny) } label: {
          Text("Don’t allow").fontWeight(.medium).frame(maxWidth: .infinity, minHeight: 30)
        }.buttonStyle(.glass)
      }
      .controlSize(.large)
      .padding(.horizontal, 20)
      .padding(.vertical, 8)
      // Leave room for the explanation at the largest text sizes.
      .dynamicTypeSize(...DynamicTypeSize.accessibility1)
      .background(Color(uiColor: .systemGroupedBackground), ignoresSafeAreaEdges: .bottom)
      .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { buttons = $0 }
    }
    .background(Color(uiColor: .systemGroupedBackground), ignoresSafeAreaEdges: .all)
    // Show every detail without dragging. Longer text scrolls.
    .presentationDetents([.height(details + buttons)])
    .presentationDragIndicator(.visible)
  }

  private func row(_ icon: String, _ title: String, _ detail: String) -> some SwiftUI.View {
    HStack(alignment: .top, spacing: 14) {
      if !typeSize.isAccessibilitySize {
        Image(systemName: icon).font(.title3).foregroundStyle(.tint).frame(width: 28).accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 2) {
        Text(title).font(.body)
        Text(detail).font(.footnote).foregroundStyle(Color(uiColor: .secondaryLabel))
      }
      .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
    .accessibilityElement(children: .combine)
  }
}
