import SwiftUI

@main
struct MacBoxApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup("MacBox") {
            RootView()
                .environmentObject(model)
        }
        .defaultSize(width: 1320, height: 840)
        .windowResizability(.contentMinSize)
        .commands {
            CommandGroup(replacing: .newItem) { }
            CommandMenu("导航") {
                Button("浏览") { model.showBrowse() }
                    .keyboardShortcut("1", modifiers: .command)
                Button("配置管理") { model.showConfigManager() }
                    .keyboardShortcut("2", modifiers: .command)
                Divider()
                Button("添加远程配置…") { model.openAddRemoteSheet() }
                    .keyboardShortcut("n", modifiers: .command)
                Button("导入本地 JSON…") { model.openLocalImporter() }
                    .keyboardShortcut("o", modifiers: .command)
            }
        }
    }
}
