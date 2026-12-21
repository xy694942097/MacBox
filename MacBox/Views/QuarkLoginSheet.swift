import AppKit
import CoreImage
import SwiftUI

private enum QRCodeRenderer {
    static func image(for string: String) -> NSImage? {
        guard !string.isEmpty,
              let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(Data(string.utf8), forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 12, y: 12))
        let context = CIContext(options: nil)
        guard let cgImage = context.createCGImage(scaled, from: scaled.extent.integral) else { return nil }
        return NSImage(cgImage: cgImage, size: NSSize(width: cgImage.width, height: cgImage.height))
    }
}

struct QuarkLoginSheet: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            header
            Divider().overlay(AppTheme.border)

            if let qr = model.quarkQRLogin, let image = QRCodeRenderer.image(for: qr.loginURL.absoluteString) {
                qrContent(image: image)
            } else if model.isQuarkLoggedIn {
                loggedInContent
            } else if let error = model.quarkLoginError {
                errorContent(error)
            } else {
                loadingContent
            }

            Text("二维码由夸克官方登录地址在本机生成；扫码确认后，登录会话只保存到本机钥匙串，不会写入日志或发送到其他服务。")
                .font(.system(size: 11))
                .foregroundStyle(AppTheme.textTertiary)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)

            HStack {
                if !model.isQuarkLoggedIn {
                    Button {
                        model.beginQuarkQRLogin()
                    } label: {
                        Label("刷新二维码", systemImage: "arrow.clockwise")
                    }
                    .buttonStyle(SecondaryButtonStyle())
                    .disabled(model.isQuarkLoggingIn && model.quarkQRLogin == nil)
                    .accessibilityIdentifier("quarkRefreshQRButton")
                }
                Spacer()
                Button("关闭") {
                    model.closeQuarkLogin()
                }
                .buttonStyle(SecondaryButtonStyle())
                .accessibilityIdentifier("quarkCloseButton")
            }
        }
        .padding(24)
        .frame(width: 460)
        .background(AppTheme.background)
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 12) {
            ZStack {
                Circle()
                    .fill(AppTheme.infoSoft)
                    .frame(width: 42, height: 42)
                Image(systemName: "qrcode")
                    .font(.system(size: 19, weight: .semibold))
                    .foregroundStyle(AppTheme.info)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("夸克网盘扫码登录")
                    .font(.system(size: 18, weight: .bold))
                    .foregroundStyle(AppTheme.textPrimary)
                    .accessibilityIdentifier("quarkLoginTitle")
                Text("使用手机夸克 App 扫描二维码，并在手机上确认登录")
                    .font(.system(size: 12))
                    .foregroundStyle(AppTheme.textSecondary)
            }
            Spacer()
        }
    }

    private var loadingContent: some View {
        VStack(spacing: 12) {
            ProgressView()
                .controlSize(.regular)
                .tint(AppTheme.accent)
            Text("正在向夸克官方登录服务申请二维码…")
                .font(.system(size: 12.5))
                .foregroundStyle(AppTheme.textSecondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 34)
        .accessibilityIdentifier("quarkLoginLoading")
    }

    private func qrContent(image: NSImage) -> some View {
        VStack(spacing: 12) {
            Image(nsImage: image)
                .interpolation(.none)
                .resizable()
                .frame(width: 232, height: 232)
                .padding(34)
                .background(Color.white)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .accessibilityLabel("夸克网盘登录二维码")
                .accessibilityIdentifier("quarkLoginQRImage")

            HStack(spacing: 8) {
                ProgressView()
                    .controlSize(.small)
                    .tint(AppTheme.accent)
                Text("等待手机扫码确认…")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(AppTheme.textSecondary)
                    .accessibilityIdentifier("quarkLoginWaitingStatus")
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func errorContent(_ message: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 26, weight: .semibold))
                .foregroundStyle(AppTheme.warning)
            Text("二维码登录失败")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(AppTheme.textPrimary)
            Text(message)
                .font(.system(size: 12.5))
                .foregroundStyle(AppTheme.textSecondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("quarkLoginError")
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 20)
    }

    private var loggedInContent: some View {
        VStack(spacing: 12) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 28, weight: .semibold))
                .foregroundStyle(AppTheme.success)
            Text("已登录夸克网盘")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(AppTheme.textPrimary)
                .accessibilityIdentifier("quarkLoggedInTitle")
            Text("登录会话保存在本机钥匙串。播放云盘资源时会使用该会话刷新播放地址。")
                .font(.system(size: 12.5))
                .foregroundStyle(AppTheme.textSecondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 10) {
                Button("重新扫码登录") {
                    model.beginQuarkQRLogin()
                }
                .buttonStyle(SecondaryButtonStyle())
                .accessibilityIdentifier("quarkReloginButton")
                Button("退出登录") {
                    model.logoutQuark()
                }
                .buttonStyle(DangerButtonStyle())
                .accessibilityIdentifier("quarkLogoutButton")
            }
            .padding(.top, 2)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 20)
    }
}
