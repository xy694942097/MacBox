import SwiftUI
import UniformTypeIdentifiers

struct RootView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        HStack(spacing: 0) {
            SidebarView()
                .frame(width: model.libraryPreferences.sidebarCollapsed ? 64 : 300)
                .animation(.easeInOut(duration: 0.18), value: model.libraryPreferences.sidebarCollapsed)
                .background(AppTheme.sidebar)

            Rectangle()
                .fill(AppTheme.border)
                .frame(width: 1)

            VStack(spacing: 0) {
                banners
                Group {
                    switch model.section {
                    case .browse:
                        BrowseContainerView()
                    case .configs:
                        ConfigManagerView()
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(AppTheme.background)
        }
        .frame(minWidth: 1100, minHeight: 720)
        .preferredColorScheme(model.libraryPreferences.appearanceMode.preferredColorScheme)
        .sheet(isPresented: $model.isAddRemoteSheetPresented) {
            AddRemoteConfigSheet()
                .environmentObject(model)
        }
        .sheet(isPresented: $model.isQuarkLoginPresented) {
            QuarkLoginSheet()
                .environmentObject(model)
        }
        .fileImporter(
            isPresented: $model.isLocalImporterPresented,
            allowedContentTypes: [.json, .plainText],
            allowsMultipleSelection: false
        ) { result in
            switch result {
            case .success(let urls):
                guard let url = urls.first else { return }
                Task { @MainActor in
                    _ = await model.importLocalConfig(from: url)
                }
            case .failure(let error):
                let nsError = error as NSError
                if !(nsError.domain == NSCocoaErrorDomain && nsError.code == NSUserCancelledError) {
                    model.alertMessage = "无法选择文件：\(error.localizedDescription)"
                }
            }
        }
        .alert("提示", isPresented: Binding(
            get: { model.alertMessage != nil },
            set: { if !$0 { model.alertMessage = nil } }
        )) {
            Button("好", role: .cancel) { model.alertMessage = nil }
        } message: {
            Text(model.alertMessage ?? "")
        }
    }

    @ViewBuilder
    private var banners: some View {
        VStack(spacing: 8) {
            if let warning = model.stateLoadWarning {
                InlineBanner(
                    text: warning,
                    icon: "exclamationmark.triangle.fill",
                    tint: AppTheme.warning,
                    background: AppTheme.warningSoft,
                    onDismiss: { model.dismissStateLoadWarning() },
                    accessibilityID: "stateWarningBanner"
                )
            }
            if let storageError = model.storageErrorMessage {
                InlineBanner(
                    text: storageError,
                    icon: "externaldrive.badge.exclamationmark",
                    tint: AppTheme.danger,
                    background: AppTheme.dangerSoft,
                    onDismiss: nil,
                    accessibilityID: "storageErrorBanner"
                )
            }
            if let notice = model.noticeMessage {
                let tone = model.noticeTone
                InlineBanner(
                    text: notice,
                    icon: tone == .warning ? "exclamationmark.triangle.fill" : (tone == .success ? "checkmark.circle.fill" : "info.circle.fill"),
                    tint: tone == .warning ? AppTheme.warning : (tone == .success ? AppTheme.success : AppTheme.info),
                    background: tone == .warning ? AppTheme.warningSoft : (tone == .success ? AppTheme.successSoft : AppTheme.infoSoft),
                    onDismiss: { model.dismissNotice() },
                    accessibilityID: tone == .warning ? "noticeBannerWarning" : "noticeBanner"
                )
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, model.noticeMessage == nil && model.stateLoadWarning == nil && model.storageErrorMessage == nil ? 0 : 14)
    }
}
