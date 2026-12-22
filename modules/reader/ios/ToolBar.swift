import SwiftUI

struct ToolBar: SwiftUI.View {
  let page: BarPage
  let reply: ScreenReply

  var body: some SwiftUI.View {
    GlassEffectContainer(spacing: 8) {
      HStack(spacing: 8) {
        ForEach(page.groups.indices, id: \.self) { group in
          if group > 0 { Spacer(minLength: 0) }
          HStack(spacing: 0) {
            ForEach(page.groups[group], id: \.id) { item in
              Button { reply(item.id, "", "") } label: {
                HStack(spacing: 7) {
                  if let icon = item.icon { Image(systemName: icon).fontWeight(.semibold) }
                  if let text = item.text { Text(text).font(.subheadline.weight(.semibold)).monospacedDigit().lineLimit(1) }
                }
                .padding(.horizontal, item.text == nil ? 0 : 12)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain).disabled(item.disabled == true)
              .opacity(item.disabled == true ? 0.35 : 1)
              .accessibilityLabel(item.label).accessibilityValue(item.value ?? "")
            }
          }.glassEffect(.regular.interactive(), in: Capsule())
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }
}
