import AppKit
import SwiftUI

// MARK: - Palette

/// Resolved semantic colors for one appearance (light or dark) and accent.
/// Views only use `AppTheme` semantic roles, never raw hex values, so every
/// surface, selection state and control stays consistent across themes.
struct ThemePalette {
    let background: NSColor
    let sidebar: NSColor
    let surface: NSColor
    let surfaceElevated: NSColor
    let surfaceHover: NSColor
    let border: NSColor
    let borderStrong: NSColor

    let textPrimary: NSColor
    let textSecondary: NSColor
    let textTertiary: NSColor

    let accent: NSColor
    let accentDeep: NSColor
    let accentOn: NSColor
    let accentSoft: NSColor
    let accentBorder: NSColor

    let success: NSColor
    let successSoft: NSColor
    let warning: NSColor
    let warningSoft: NSColor
    let danger: NSColor
    let dangerSoft: NSColor
    let info: NSColor
    let infoSoft: NSColor
    let shadow: NSColor

    private static func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> NSColor {
        NSColor(srgbRed: r, green: g, blue: b, alpha: a)
    }

    static func accentColors(for theme: AppAccentTheme, dark: Bool) -> (accent: NSColor, deep: NSColor, on: NSColor) {
        if dark {
            switch theme {
            case .blue:
                return (color(0.129, 0.588, 0.953), color(0.098, 0.463, 0.824), color(0.043, 0.071, 0.125))
            case .violet:
                return (color(0.655, 0.545, 0.980), color(0.486, 0.361, 0.902), color(0.055, 0.063, 0.125))
            case .teal:
                return (color(0.176, 0.831, 0.749), color(0.078, 0.639, 0.580), color(0.024, 0.125, 0.114))
            case .amber:
                return (color(0.961, 0.690, 0.255), color(0.831, 0.541, 0.102), color(0.125, 0.086, 0.039))
            }
        }
        switch theme {
        case .blue:
            return (color(0.082, 0.396, 0.753), color(0.051, 0.278, 0.631), color(1, 1, 1))
        case .violet:
            return (color(0.357, 0.294, 0.769), color(0.247, 0.192, 0.639), color(1, 1, 1))
        case .teal:
            return (color(0.000, 0.475, 0.420), color(0.000, 0.349, 0.310), color(1, 1, 1))
        case .amber:
            return (color(0.561, 0.322, 0.000), color(0.420, 0.239, 0.000), color(1, 1, 1))
        }
    }

    static func make(dark: Bool, accentTheme: AppAccentTheme) -> ThemePalette {
        let accent = accentColors(for: accentTheme, dark: dark)
        let titleTone: NSColor = dark ? color(0.298, 0.686, 0.314) : color(0.180, 0.490, 0.196)
        let warning: NSColor = dark ? color(1.000, 0.655, 0.149) : color(0.604, 0.341, 0.000)
        let danger: NSColor = dark ? color(0.937, 0.325, 0.314) : color(0.776, 0.157, 0.157)
        let info: NSColor = dark ? color(0.259, 0.647, 0.961) : color(0.082, 0.396, 0.753)
        let accentSoftAlpha: CGFloat = dark ? 0.18 : 0.12
        let toneSoftAlpha: CGFloat = dark ? 0.16 : 0.12
        let accentBorderAlpha: CGFloat = dark ? 0.55 : 0.45

        if dark {
            return ThemePalette(
                background: color(0.071, 0.071, 0.071),
                sidebar: color(0.094, 0.094, 0.094),
                surface: color(0.118, 0.118, 0.118),
                surfaceElevated: color(0.157, 0.157, 0.157),
                surfaceHover: color(0.196, 0.196, 0.196),
                border: color(0.235, 0.235, 0.235),
                borderStrong: color(0.318, 0.318, 0.318),
                textPrimary: color(0.937, 0.937, 0.937),
                textSecondary: color(0.678, 0.678, 0.678),
                textTertiary: color(0.560, 0.560, 0.560),
                accent: accent.accent,
                accentDeep: accent.deep,
                accentOn: accent.on,
                accentSoft: accent.accent.withAlphaComponent(accentSoftAlpha),
                accentBorder: accent.accent.withAlphaComponent(accentBorderAlpha),
                success: titleTone,
                successSoft: titleTone.withAlphaComponent(toneSoftAlpha),
                warning: warning,
                warningSoft: warning.withAlphaComponent(toneSoftAlpha),
                danger: danger,
                dangerSoft: danger.withAlphaComponent(toneSoftAlpha),
                info: info,
                infoSoft: info.withAlphaComponent(toneSoftAlpha),
                shadow: NSColor.black.withAlphaComponent(0.40)
            )
        }
        return ThemePalette(
            background: color(0.957, 0.961, 0.969),
            sidebar: color(0.925, 0.933, 0.949),
            surface: color(1.000, 1.000, 1.000),
            surfaceElevated: color(0.941, 0.949, 0.961),
            surfaceHover: color(0.894, 0.906, 0.925),
            border: color(0.843, 0.859, 0.886),
            borderStrong: color(0.725, 0.753, 0.796),
            textPrimary: color(0.106, 0.122, 0.141),
            textSecondary: color(0.306, 0.337, 0.388),
            textTertiary: color(0.361, 0.400, 0.459),
            accent: accent.accent,
            accentDeep: accent.deep,
            accentOn: accent.on,
            accentSoft: accent.accent.withAlphaComponent(accentSoftAlpha),
            accentBorder: accent.accent.withAlphaComponent(accentBorderAlpha),
            success: titleTone,
            successSoft: titleTone.withAlphaComponent(toneSoftAlpha),
            warning: warning,
            warningSoft: warning.withAlphaComponent(toneSoftAlpha),
            danger: danger,
            dangerSoft: danger.withAlphaComponent(toneSoftAlpha),
            info: info,
            infoSoft: info.withAlphaComponent(toneSoftAlpha),
            shadow: NSColor.black.withAlphaComponent(0.16)
        )
    }
}

/// Global accent selection read by the dynamic `AppTheme` colors. The value is
/// restored from `library.json` on launch and updated when the user picks a
/// different accent.
enum ThemeRuntime {
    static var accentTheme: AppAccentTheme = .blue
}

extension AppAppearanceMode {
    /// `nil` follows the system appearance; light/dark pin the window.
    var preferredColorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

enum AppTheme {
    private static func dynamic(_ keyPath: KeyPath<ThemePalette, NSColor>) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            let palette = ThemePalette.make(dark: isDark, accentTheme: ThemeRuntime.accentTheme)
            return palette[keyPath: keyPath]
        })
    }

    // Semantic surfaces
    static let background = dynamic(\.background)
    static let sidebar = dynamic(\.sidebar)
    static let surface = dynamic(\.surface)
    static let surfaceElevated = dynamic(\.surfaceElevated)
    static let surfaceHover = dynamic(\.surfaceHover)
    static let border = dynamic(\.border)
    static let borderStrong = dynamic(\.borderStrong)

    // Text
    static let textPrimary = dynamic(\.textPrimary)
    static let textSecondary = dynamic(\.textSecondary)
    static let textTertiary = dynamic(\.textTertiary)

    // Accent + selected states
    static let accent = dynamic(\.accent)
    static let accentDeep = dynamic(\.accentDeep)
    /// Text/glyph color placed on top of a filled accent surface.
    static let accentOn = dynamic(\.accentOn)
    static let accentSoft = dynamic(\.accentSoft)
    static let accentBorder = dynamic(\.accentBorder)

    // Status tones
    static let success = dynamic(\.success)
    static let successSoft = dynamic(\.successSoft)
    static let warning = dynamic(\.warning)
    static let warningSoft = dynamic(\.warningSoft)
    static let danger = dynamic(\.danger)
    static let dangerSoft = dynamic(\.dangerSoft)
    static let info = dynamic(\.info)
    static let infoSoft = dynamic(\.infoSoft)
    static let shadow = dynamic(\.shadow)

    // Fixed immersive video-stage tokens: the player surface stays dark and
    // readable regardless of the window appearance.
    static let playerStage = Color.black
    static let playerScrim = Color.black.opacity(0.62)
    static let playerText = Color.white
    static let playerTextSecondary = Color.white.opacity(0.76)
    static let playerTextTertiary = Color.white.opacity(0.55)
    static let playerOverlayDanger = Color(red: 1.0, green: 0.45, blue: 0.45)
    static let playerOverlayWarning = Color(red: 1.0, green: 0.76, blue: 0.45)

    static func previewSwatch(for theme: AppAccentTheme, dark: Bool) -> Color {
        Color(nsColor: ThemePalette.accentColors(for: theme, dark: dark).accent)
    }
}

// MARK: - Shared modifiers / button styles

struct SurfacePanel: ViewModifier {
    var cornerRadius: CGFloat = 14
    var fill: Color = AppTheme.surface
    var border: Color = AppTheme.border

    func body(content: Content) -> some View {
        content
            .background(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(fill)
            )
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(border, lineWidth: 1)
            )
    }
}

extension View {
    func surfacePanel(cornerRadius: CGFloat = 14, fill: Color = AppTheme.surface, border: Color = AppTheme.border) -> some View {
        modifier(SurfacePanel(cornerRadius: cornerRadius, fill: fill, border: border))
    }
}

struct PrimaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(AppTheme.accentOn)
            .padding(.horizontal, 16)
            .padding(.vertical, 9)
            .background(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(AppTheme.accent)
                    .opacity(configuration.isPressed ? 0.8 : 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
}

struct SecondaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(AppTheme.textPrimary)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(configuration.isPressed ? AppTheme.surfaceHover : AppTheme.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .strokeBorder(AppTheme.borderStrong, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
    }
}

struct GhostButtonStyle: ButtonStyle {
    var tint: Color = AppTheme.textSecondary

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(configuration.isPressed ? AppTheme.textPrimary : tint)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(configuration.isPressed ? AppTheme.surfaceHover : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

struct DangerButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(AppTheme.danger)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(configuration.isPressed ? AppTheme.dangerSoft.opacity(1.6) : AppTheme.dangerSoft)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .strokeBorder(AppTheme.danger.opacity(0.3), lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
    }
}

/// Button style used on the fixed-dark video stage so overlay actions stay
/// legible and immersive in both light and dark window appearances.
struct PlayerOverlayButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12.5, weight: .semibold))
            .foregroundStyle(AppTheme.playerText)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color.white.opacity(configuration.isPressed ? 0.24 : 0.14))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.28), lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

// MARK: - Appearance settings

struct AppearanceMenuButton: View {
    var isSelected: Bool = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "paintpalette")
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(isSelected ? AppTheme.accent : AppTheme.textSecondary)
                .frame(width: 28, height: 28)
                .background(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .fill(isSelected ? AppTheme.accentSoft : AppTheme.surface)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .strokeBorder(isSelected ? AppTheme.accentBorder : AppTheme.border, lineWidth: 1)
                )
        }
        .buttonStyle(.plain)
        .help("外观设置")
        .accessibilityLabel("外观设置")
        .accessibilityIdentifier("appearanceButton")
    }
}

struct AppearanceSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.colorScheme) private var colorScheme
    var onClose: (() -> Void)?

    private var isDarkPreview: Bool {
        model.libraryPreferences.appearanceMode == .dark
            || (model.libraryPreferences.appearanceMode == .system && colorScheme == .dark)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("外观")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(AppTheme.textPrimary)
                Spacer()
                if let onClose {
                    Button(action: onClose) {
                        Image(systemName: "xmark")
                            .font(.system(size: 9, weight: .bold))
                            .foregroundStyle(AppTheme.textTertiary)
                            .frame(width: 20, height: 20)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help("收起外观设置")
                    .accessibilityLabel("收起外观设置")
                    .accessibilityIdentifier("appearanceCloseButton")
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("模式")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(AppTheme.textTertiary)
                HStack(spacing: 5) {
                    ForEach(AppAppearanceMode.allCases) { mode in
                        modeButton(mode)
                    }
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("主题色")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(AppTheme.textTertiary)
                HStack(spacing: 8) {
                    ForEach(AppAccentTheme.allCases) { theme in
                        accentButton(theme)
                    }
                }
            }

            Text("外观设置会自动保存在本机，重启后保持当前选择。")
                .font(.system(size: 10))
                .foregroundStyle(AppTheme.textTertiary)
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(AppTheme.surface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(AppTheme.border, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("appearanceSettings")
    }

    private func modeButton(_ mode: AppAppearanceMode) -> some View {
        let selected = model.libraryPreferences.appearanceMode == mode
        return Button {
            model.setAppearanceMode(mode)
        } label: {
            Text(mode.title)
                .font(.system(size: 11, weight: selected ? .semibold : .medium))
                .foregroundStyle(selected ? AppTheme.accent : AppTheme.textSecondary)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .fill(selected ? AppTheme.accentSoft : AppTheme.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .strokeBorder(selected ? AppTheme.accentBorder : AppTheme.border, lineWidth: 1)
                )
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("appearanceMode-\(mode.rawValue)")
    }

    private func accentButton(_ theme: AppAccentTheme) -> some View {
        let selected = model.libraryPreferences.accentTheme == theme
        return Button {
            model.setAccentTheme(theme)
        } label: {
            VStack(spacing: 4) {
                ZStack {
                    Circle()
                        .fill(AppTheme.previewSwatch(for: theme, dark: isDarkPreview))
                        .frame(width: 20, height: 20)
                    Circle()
                        .strokeBorder(selected ? AppTheme.textPrimary : AppTheme.border, lineWidth: selected ? 2 : 1)
                        .frame(width: 28, height: 28)
                }
                .frame(width: 28, height: 28)
                Text(theme.title)
                    .font(.system(size: 9.5, weight: selected ? .semibold : .regular))
                    .foregroundStyle(selected ? AppTheme.textPrimary : AppTheme.textSecondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(theme.title)主题色")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("accentTheme-\(theme.rawValue)")
    }
}
