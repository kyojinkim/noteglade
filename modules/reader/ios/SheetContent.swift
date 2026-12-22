import SwiftUI

private extension SwiftUI.View {
  func sheetList(_ actions: SheetActions, top: CGFloat = 8) -> some SwiftUI.View {
    contentMargins(.top, top, for: .scrollContent)
    .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height + $0.contentInsets.top } action: { _, height in
      actions.fit(height)
    }
    // Partial sheets are clear glass by default, which makes text
    // unreadable over a bright dashboard.
    .scrollContentBackground(.hidden)
    .background(Color(uiColor: .systemGroupedBackground), ignoresSafeAreaEdges: .all)
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        Button(role: .close) { actions.leave("close", "") }.accessibilityLabel("Close")
      }
    }
  }
}

struct ChoicesSheet: SwiftUI.View {
  let page: ChoicesPage
  let actions: SheetActions
  @State private var copied: String?

  private func choose(_ choice: ChoicesPage.Choice) {
    guard let text = choice.copy else { return actions.leave("choose", choice.label) }
    guard copied == nil, Clipboard.copy(text) else { return }
    copied = choice.label
    // Long enough to read "Copied" before the menu closes.
    Task {
      try? await Task.sleep(for: .milliseconds(700))
      actions.leave("close", "")
      // A swipe that the person takes back keeps the menu open. The row must work again.
      try? await Task.sleep(for: .milliseconds(600))
      copied = nil
    }
  }

  var body: some SwiftUI.View {
    NavigationStack {
      List {
        Group {
          Section {
            ForEach(page.choices, id: \.label) { choice in
              Button { choose(choice) } label: {
                HStack(spacing: 14) {
                  if let icon = choice.icon {
                    Image(systemName: copied == choice.label ? "checkmark" : icon)
                      .contentTransition(.symbolEffect(.replace))
                      .foregroundStyle(.tint).frame(width: 26)
                  }
                  Text(copied == choice.label ? "Copied" : choice.label)
                    .font(choice.fontSize.map { .system(size: $0) } ?? .body)
                    .foregroundStyle(Color.primary)
                  Spacer(minLength: 0)
                  if choice.selected == true {
                    Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(.tint)
                  }
                }.contentShape(Rectangle())
              }
              .accessibilityLabel(copied == choice.label ? "Copied" : choice.label)
              .accessibilityAddTraits(choice.selected == true ? .isSelected : [])
            }
          } header: {
            if let info = page.info {
              VStack(alignment: .leading, spacing: 2) {
                Text(info.path).lineLimit(3)
                info.status.accessibilityLabel(info.spokenStatus)
              }.font(.footnote).textCase(nil)
            }
          }
        }.listRowSeparator(.hidden)
      }
      .navigationTitle(page.title)
      .navigationBarTitleDisplayMode(.inline)
      // A header brings its own space.
      .sheetList(actions, top: page.info == nil ? 8 : 0)
    }
  }
}

struct StorageSheet: SwiftUI.View {
  let page: StoragePage
  let actions: SheetActions
  private let colors: [Color] = [.blue, .teal, .orange]

  var body: some SwiftUI.View {
    NavigationStack {
      List {
        Group {
          Section {
            VStack(alignment: .leading, spacing: 14) {
              HStack(alignment: .firstTextBaseline) {
                Text(page.amount).font(.largeTitle.bold())
                Spacer()
                Text(page.count).foregroundStyle(.secondary)
              }
              GeometryReader { space in
                let total = max(1, page.parts.reduce(0) { $0 + $1.bytes })
                HStack(spacing: 0) {
                  ForEach(page.parts.indices, id: \.self) { index in
                    colors[index % colors.count].frame(width: space.size.width * page.parts[index].bytes / total)
                  }
                }
              }
              .frame(height: 10).background(.quaternary).clipShape(Capsule()).accessibilityHidden(true)
            }.padding(.vertical, 6)
            ForEach(page.parts.indices, id: \.self) { index in
              LabeledContent {
                Text(page.parts[index].size).monospacedDigit()
              } label: {
                Label { Text(page.parts[index].name) } icon: {
                  Circle().fill(colors[index % colors.count]).frame(width: 10, height: 10)
                }
              }
            }
          } footer: {
            Text("Shared images count once. Removing a download keeps the original in your vault.")
          }
          Section {
            Button { actions.leave("settings", "") } label: {
              Label("Storage settings", systemImage: "slider.horizontal.3")
            }
          }
        }.listRowSeparator(.hidden)
      }
      .navigationTitle(page.title)
      .navigationBarTitleDisplayMode(.inline)
      .sheetList(actions)
    }
  }
}

struct PagesSheet: SwiftUI.View {
  let page: PagesPage
  let actions: SheetActions

  var body: some SwiftUI.View {
    NavigationStack {
      ScrollViewReader { reader in
        List(1...max(1, page.count), id: \.self) { number in
          Button { actions.leave("page", String(number)) } label: {
            HStack {
              Text("Page \(number)").foregroundStyle(Color.primary)
              Spacer()
              if number == page.current { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(.tint) }
            }.contentShape(Rectangle())
          }
          .accessibilityAddTraits(number == page.current ? .isSelected : [])
          .listRowSeparator(.hidden)
        }
        .onAppear { reader.scrollTo(page.current, anchor: .center) }
      }
      .navigationTitle("Pages")
      .navigationBarTitleDisplayMode(.inline)
      .sheetList(actions)
    }
  }
}
