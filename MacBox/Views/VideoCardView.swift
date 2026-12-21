import SwiftUI

struct VideoCardView: View {
    let video: CMSVideoSummary
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 8) {
                ZStack(alignment: .bottomLeading) {
                    PosterView(url: video.posterURL)
                    if let remarks = video.remarks, !remarks.isEmpty {
                        Text(remarks)
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.white)
                            .lineLimit(1)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(
                                Capsule(style: .continuous)
                                    .fill(Color.black.opacity(0.72))
                            )
                            .padding(8)
                    }
                }

                Text(video.name)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(AppTheme.textPrimary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)

                HStack(spacing: 6) {
                    if let typeName = video.typeName, !typeName.isEmpty {
                        Text(typeName)
                            .lineLimit(1)
                    }
                    if let year = video.year, !year.isEmpty {
                        if video.typeName?.isEmpty == false {
                            Text("·")
                        }
                        Text(year)
                    }
                    Spacer(minLength: 0)
                }
                .font(.system(size: 11))
                .foregroundStyle(AppTheme.textTertiary)
                .frame(height: 14)
            }
            .padding(8)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(hovering ? AppTheme.surfaceElevated : AppTheme.surface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(hovering ? AppTheme.accentBorder : AppTheme.border, lineWidth: 1)
            )
            .scaleEffect(hovering ? 1.015 : 1.0)
            .animation(.easeOut(duration: 0.14), value: hovering)
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityIdentifier("video-card-\(video.id)")
        .accessibilityLabel(accessibilityText)
    }

    private var accessibilityText: String {
        if let remarks = video.remarks, !remarks.isEmpty {
            return "\(video.name)，\(remarks)"
        }
        return video.name
    }
}
