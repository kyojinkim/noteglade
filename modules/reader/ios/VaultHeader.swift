import SwiftUI

struct VaultHeaderIcon: View {
  let symbol: String

  var body: some View {
    Image(systemName: symbol)
      .font(.system(size: 17, weight: .semibold))
      .frame(width: 44, height: 44)
      .contentShape(Rectangle())
  }
}

struct VaultHeaderButton: View {
  let label: String
  let symbol: String
  let action: () -> Void

  var body: some View {
    Button(action: action) { VaultHeaderIcon(symbol: symbol).foregroundStyle(Color.primary) }
      .buttonStyle(.plain)
      .accessibilityLabel(label)
      .fixedSize()
  }
}

struct NoteAccessShield: View {
  var body: some View {
    Image(systemName: "checkmark.shield.fill")
      .font(.subheadline.weight(.semibold))
      .foregroundStyle(.tint)
      .fixedSize()
      .accessibilityHidden(true)
  }
}

// The same row overlays Home and each of the three library tabs.
struct VaultHeader<Actions: View>: View {
  let title: String
  let subtitle: String
  var noteAccess = false
  // Set for an open document. A tap on its name shows the rest.
  var info: DocumentInfo?
  var back: (() -> Void)?
  @ViewBuilder var actions: () -> Actions
  @State private var showsInfo = false
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    GlassEffectContainer(spacing: 6) {
      HStack(alignment: typeSize.isAccessibilitySize ? .top : .center, spacing: 12) {
        if let back {
          VaultHeaderButton(label: "Back", symbol: "chevron.left", action: back)
            .glassEffect(.regular.interactive(), in: Circle())
            .accessibilityIdentifier("folder-back")
        }
        if let info {
          heading
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .onTapGesture { showsInfo = true }
            .popover(isPresented: $showsInfo, arrowEdge: .top) { DocumentPopover(title: title, info: info) }
        } else {
          heading
        }
        Spacer(minLength: 0)
        if Actions.self != EmptyView.self {
          // Neighbouring controls share one surface, like the system bars.
          HStack(spacing: 0) { actions() }
            .glassEffect(.regular.interactive(), in: Capsule())
        }
      }
      .frame(minHeight: 44)
      .padding(.horizontal, 16)
      .padding(.bottom, 8)
    }
    // Pinned bars stop growing here, like the system bars, so content stays visible.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }

  private var age: String? { info?.offline == true ? info?.checked : nil }

  private var heading: some View {
    VStack(alignment: .leading, spacing: 1) {
      HStack(spacing: 5) {
        Text(title)
          // One size on every screen. A long name is cut instead of shrinking.
          .font(.title3.bold())
          .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
          .truncationMode(.middle)
          .accessibilityLabel(noteAccess ? title + ". Note access on" : title)
          .accessibilityAddTraits(info == nil ? .isHeader : [.isHeader, .isButton])
          .accessibilityHint(info == nil ? "" : "Shows the full path")
          .accessibilityAction { showsInfo = info != nil }
        if noteAccess { NoteAccessShield() }
        if info != nil {
          Image(systemName: "chevron.down")
            .font(.caption.weight(.bold))
            .foregroundStyle(Color.primary.opacity(0.6))
            .fixedSize()
            .accessibilityHidden(true)
        }
      }
      if !subtitle.isEmpty || info != nil {
        // Without a connection, the age of the text matters.
        HStack(spacing: 4) {
          DocumentInfo.line(subtitle, age)
            .lineLimit(1)
            .truncationMode(.middle)
            .accessibilityLabel(DocumentInfo.spoken(subtitle, age))
          if let info, info.saved, !info.offline {
            Image(systemName: "arrow.down.circle.fill").accessibilityLabel("Saved offline")
          }
        }
        .font(.footnote)
        .foregroundStyle(Color.primary.opacity(0.75))
      }
    }
    .multilineTextAlignment(.leading)
  }
}

struct PinnedVaultHeader<Actions: View>: ViewModifier {
  let title: String
  let subtitle: String
  var info: DocumentInfo?
  var back: (() -> Void)?
  // Keep the modifier in place in full screen so the content keeps its position.
  var hidden = false
  @ViewBuilder var actions: () -> Actions
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

  func body(content: Content) -> some View {
    // Let the system soften only the scrolling rows behind the bar.
    content
      .toolbar(.hidden, for: .navigationBar)
      .safeAreaBar(edge: .top, spacing: 0) {
        if !hidden {
          VaultHeader(title: title, subtitle: subtitle, info: info, back: back, actions: actions)
            .background {
              if reduceTransparency { Color(uiColor: .systemBackground).ignoresSafeArea(edges: .top) }
            }
        }
      }
      .scrollEdgeEffectStyle(.soft, for: .top)
      .scrollEdgeEffectHidden(reduceTransparency, for: .top)
  }
}
