import SwiftUI

struct AddRemoteConfigSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var urlText = ""
    @FocusState private var urlFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 12) {
                BrandMark(size: 38)
                VStack(alignment: .leading, spacing: 3) {
                    Text("添加远程配置")
                        .font(.system(size: 19, weight: .bold))
                        .foregroundStyle(AppTheme.textPrimary)
                    Text("输入 TVBox 风格 JSON 配置的 HTTP(S) 地址")
                        .font(.system(size: 12))
                        .foregroundStyle(AppTheme.textSecondary)
                }
            }

            VStack(alignment: .leading, spacing: 8) {
                Text("配置 URL")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(AppTheme.textSecondary)

                TextField("https://example.com/tvbox.json", text: $urlText)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13, design: .monospaced))
                    .foregroundStyle(AppTheme.textPrimary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(AppTheme.background)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(urlFocused ? AppTheme.accentBorder : AppTheme.border, lineWidth: 1)
                    )
                    .focused($urlFocused)
                    .disabled(model.isAddingRemoteConfig)
                    .onSubmit { submit() }
                    .accessibilityIdentifier("remoteURLField")

                Text("添加后会立即下载并解析 sites。仅启用兼容的 HTTP 苹果 CMS JSON 站点；不支持的类型会在站点列表明确标明原因，不会伪装成可加载。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(AppTheme.textTertiary)
                    .lineSpacing(2.5)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let error = model.addConfigError {
                InlineBanner(
                    text: error,
                    icon: "exclamationmark.triangle.fill",
                    tint: AppTheme.danger,
                    background: AppTheme.dangerSoft,
                    onDismiss: nil,
                    accessibilityID: "addConfigError"
                )
            }

            HStack(spacing: 10) {
                Spacer()
                Button("取消") {
                    model.closeAddRemoteSheet()
                }
                .buttonStyle(SecondaryButtonStyle())
                .disabled(model.isAddingRemoteConfig)
                .keyboardShortcut(.cancelAction)
                .accessibilityIdentifier("cancelAddConfigButton")

                Button {
                    submit()
                } label: {
                    HStack(spacing: 7) {
                        if model.isAddingRemoteConfig {
                            ProgressView()
                                .controlSize(.small)
                                .tint(AppTheme.accentOn)
                        }
                        Text(model.isAddingRemoteConfig ? "正在获取配置…" : "添加并解析")
                    }
                    .frame(minWidth: 96)
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(model.isAddingRemoteConfig || urlText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier("addRemoteSubmitButton")
            }
        }
        .padding(24)
        .frame(width: 540)
        .background(AppTheme.surface)
        .onAppear {
            urlFocused = true
        }
    }

    private func submit() {
        guard !model.isAddingRemoteConfig else { return }
        let text = urlText
        Task {
            let success = await model.addRemoteConfig(urlString: text)
            if success {
                dismiss()
            }
        }
    }
}
