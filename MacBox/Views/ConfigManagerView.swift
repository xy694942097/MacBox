import SwiftUI

struct ConfigManagerView: View {
    @EnvironmentObject private var model: AppModel
    @State private var pendingDelete: StoredConfiguration?

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider().overlay(AppTheme.border)

            if model.state.configurations.isEmpty {
                emptyState
            } else {
                ScrollView {
                    LazyVStack(spacing: 14) {
                        ForEach(model.state.configurations.filter { $0.parentID == nil }) { config in
                            if config.isRepository {
                                RepositoryCardView(config: config, pendingDelete: $pendingDelete)
                            } else {
                                ConfigCardView(config: config, pendingDelete: $pendingDelete)
                            }
                        }
                        Text("状态保存位置：\(model.store.stateFileURL.path)")
                            .font(.system(size: 10.5))
                            .foregroundStyle(AppTheme.textTertiary)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 4)
                    }
                    .padding(.horizontal, 26)
                    .padding(.vertical, 20)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .alert("删除配置？", isPresented: deleteAlertBinding, presenting: pendingDelete) { config in
            Button("取消", role: .cancel) { pendingDelete = nil }
            Button("删除", role: .destructive) {
                model.deleteConfig(id: config.id)
                pendingDelete = nil
            }
        } message: { config in
            let childCount = model.descendantConfigurations(of: config.id).count
            Text(childCount > 0
                ? "将从本机移除配置「\(config.name)」及其 \(childCount) 个子仓和保存的 JSON 内容，不会影响远程文件。"
                : "将从本机移除配置「\(config.name)」及其保存的 JSON 内容，不会影响远程文件。")
        }
    }

    private var deleteAlertBinding: Binding<Bool> {
        Binding(
            get: { pendingDelete != nil },
            set: { if !$0 { pendingDelete = nil } }
        )
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                Text("配置管理")
                    .font(.system(size: 24, weight: .bold))
                    .foregroundStyle(AppTheme.textPrimary)
                    .accessibilityIdentifier("configManagerTitle")
                Text("首次启动自动加载内置真实源；可添加/刷新远程配置 URL、导入本地 JSON 或停用删除。支持 TVBox/FongMi 单配置与多仓配置（urls/repos/storeHouse 等），仅执行兼容的 HTTP 苹果 CMS JSON 站点。")
                    .font(.system(size: 12.5))
                    .foregroundStyle(AppTheme.textSecondary)
            }
            Spacer()
            Button {
                model.openAddRemoteSheet()
            } label: {
                Label("添加远程配置", systemImage: "link.badge.plus")
            }
            .buttonStyle(SecondaryButtonStyle())
            .accessibilityIdentifier("addRemoteConfigButton")

            Button {
                model.openLocalImporter()
            } label: {
                HStack(spacing: 7) {
                    if model.isImportingLocalConfig {
                        ProgressView().controlSize(.small).tint(AppTheme.accentOn)
                    } else {
                        Image(systemName: "square.and.arrow.down")
                    }
                    Text(model.isImportingLocalConfig ? "正在导入…" : "导入本地 JSON")
                }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(model.isImportingLocalConfig)
            .accessibilityIdentifier("importLocalJSONButton")
        }
        .padding(.horizontal, 26)
        .padding(.top, 22)
        .padding(.bottom, 16)
    }

    private var emptyState: some View {
        ScrollView {
            VStack(spacing: 18) {
                EmptyStateView(
                    icon: "tray.and.arrow.down",
                    title: "还没有配置文件",
                    message: "添加远程配置 URL，或导入本机的 TVBox 风格 JSON 配置。",
                    actionTitle: "添加远程配置",
                    action: { model.openAddRemoteSheet() },
                    accessibilityID: "configEmptyState"
                )
                .frame(minHeight: 300)

                VStack(alignment: .leading, spacing: 10) {
                    Text("配置格式提示")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                    Text("配置可以是常见 TVBox JSON：顶层包含 sites 数组，每个站点包含 key、name、type、api 等字段。")
                        .font(.system(size: 12.5))
                        .foregroundStyle(AppTheme.textSecondary)
                        .lineSpacing(3)
                    Text("也支持多仓配置：顶层包含 urls（或 repos、storeHouse、configs 等）子仓地址数组，应用会逐个加载并在站点栏按仓库分组；单个子仓失败不会影响其他仓库。")
                        .font(.system(size: 12.5))
                        .foregroundStyle(AppTheme.textSecondary)
                        .lineSpacing(3)
                    Text("兼容条件：type=1 且 api 为 HTTP(S) 苹果 CMS JSON 接口。")
                        .font(.system(size: 12.5))
                        .foregroundStyle(AppTheme.success)
                    Text("不支持：csp_、JAR/DEX、Python spider、XML 接口和特殊解析器——会在站点列表中明确标注。")
                        .font(.system(size: 12.5))
                        .foregroundStyle(AppTheme.warning)
                }
                .padding(18)
                .frame(maxWidth: 640, alignment: .leading)
                .surfacePanel(cornerRadius: 14)

                Text("状态保存位置：\(model.store.stateFileURL.path)")
                    .font(.system(size: 10.5))
                    .foregroundStyle(AppTheme.textTertiary)
                    .textSelection(.enabled)
            }
            .padding(.horizontal, 26)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private struct ConfigCardView: View {
    @EnvironmentObject private var model: AppModel
    let config: StoredConfiguration
    @Binding var pendingDelete: StoredConfiguration?
    @State private var expanded: Bool

    init(config: StoredConfiguration, pendingDelete: Binding<StoredConfiguration?>) {
        self.config = config
        self._pendingDelete = pendingDelete
        let report = try? config.parsedConfig()
        let count = report?.sites.count ?? 0
        self._expanded = State(initialValue: count > 0 && count <= 8)
    }

    private static let dateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "yyyy-MM-dd HH:mm"
        return formatter
    }()

    private var parsed: TVBoxConfig? {
        model.parsedConfigs[config.id]
    }

    private var parseError: String? {
        model.configParseErrors[config.id]
    }

    private var isRefreshing: Bool {
        model.refreshingConfigIDs.contains(config.id)
    }

    private var originIcon: String {
        switch config.origin {
        case .remote: return "link"
        case .local: return "doc.text"
        case .bundled: return "shippingbox"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            topRow
            if let error = config.lastRefreshError {
                InlineBanner(
                    text: error,
                    icon: "exclamationmark.triangle.fill",
                    tint: AppTheme.danger,
                    background: AppTheme.dangerSoft,
                    onDismiss: nil,
                    accessibilityID: "configRefreshError-\(config.name)"
                )
            }
            if let parseError {
                InlineBanner(
                    text: "配置解析失败：\(parseError)",
                    icon: "exclamationmark.triangle.fill",
                    tint: AppTheme.danger,
                    background: AppTheme.dangerSoft,
                    onDismiss: nil,
                    accessibilityID: "configParseError-\(config.name)"
                )
            }
            actionRow
            sitesSection
        }
        .padding(16)
        .surfacePanel(cornerRadius: 16)
    }

    private var topRow: some View {
        HStack(alignment: .top, spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(AppTheme.accentSoft)
                Image(systemName: originIcon)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(AppTheme.accent)
            }
            .frame(width: 38, height: 38)

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Text(config.name)
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                        .lineLimit(1)
                        .accessibilityIdentifier("configName-\(config.name)")
                    if config.enabled {
                        StatusBadge(text: "已启用", color: AppTheme.success, background: AppTheme.successSoft, icon: "checkmark.circle.fill")
                    } else {
                        StatusBadge(text: "已停用", color: AppTheme.textSecondary, background: AppTheme.surfaceElevated)
                    }
                }
                Text(config.origin.displaySource)
                    .font(.system(size: 11.5, design: .monospaced))
                    .foregroundStyle(AppTheme.textTertiary)
                    .lineLimit(2)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
                Text("更新于 \(Self.dateFormatter.string(from: config.updatedAt))")
                    .font(.system(size: 10.5))
                    .foregroundStyle(AppTheme.textTertiary)
            }
            Spacer(minLength: 12)
            Toggle(isOn: Binding(
                get: { config.enabled },
                set: { model.setConfigEnabled(id: config.id, enabled: $0) }
            )) {
                Text("启用")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(AppTheme.textSecondary)
            }
            .toggleStyle(.switch)
            .controlSize(.small)
            .tint(AppTheme.accent)
            .help("启用或停用这个配置；停用后其站点不会出现在浏览列表")
            .accessibilityIdentifier("configToggle-\(config.name)")
        }
    }

    private var actionRow: some View {
        HStack(spacing: 8) {
            if let parsed {
                StatusBadge(text: "共 \(parsed.sites.count) 个站点", color: AppTheme.textSecondary, background: AppTheme.surfaceElevated)
                if parsed.supportedSites.isEmpty && !parsed.unsupportedSites.isEmpty {
                    StatusBadge(text: "0 个协议兼容", color: AppTheme.warning, background: AppTheme.warningSoft, icon: "exclamationmark.triangle.fill")
                } else {
                    StatusBadge(text: "\(parsed.supportedSites.count) 个协议兼容", color: AppTheme.success, background: AppTheme.successSoft, icon: "checkmark.circle.fill")
                }
                if !parsed.unsupportedSites.isEmpty {
                    StatusBadge(text: "\(parsed.unsupportedSites.count) 个不支持", color: AppTheme.warning, background: AppTheme.warningSoft, icon: "nosign")
                }
                if !parsed.warnings.isEmpty {
                    StatusBadge(text: "\(parsed.warnings.count) 条警告", color: AppTheme.warning, background: AppTheme.warningSoft, icon: "exclamationmark.triangle.fill")
                }
            }
            Spacer(minLength: 8)
            Button {
                Task { await model.refreshConfig(id: config.id) }
            } label: {
                HStack(spacing: 6) {
                    if isRefreshing {
                        ProgressView().controlSize(.mini).tint(AppTheme.textPrimary)
                        Text("刷新中…")
                    } else {
                        Label("刷新", systemImage: "arrow.clockwise")
                    }
                }
            }
            .buttonStyle(SecondaryButtonStyle())
            .disabled(isRefreshing)
            .accessibilityIdentifier("refreshConfig-\(config.name)")

            Button {
                pendingDelete = config
            } label: {
                Label("删除", systemImage: "trash")
            }
            .buttonStyle(DangerButtonStyle())
            .disabled(isRefreshing)
            .accessibilityIdentifier("deleteConfig-\(config.name)")
        }
    }

    @ViewBuilder
    private var sitesSection: some View {
        if let parsed {
            if parsed.sites.isEmpty {
                Text("该配置的 sites 数组为空，没有可显示的站点。")
                    .font(.system(size: 12))
                    .foregroundStyle(AppTheme.textTertiary)
            } else {
                Divider().overlay(AppTheme.border)
                Button {
                    withAnimation(.easeInOut(duration: 0.16)) {
                        expanded.toggle()
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: expanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 10, weight: .bold))
                        Text(expanded ? "收起站点兼容性" : "查看站点兼容性（\(parsed.sites.count)）")
                            .font(.system(size: 12, weight: .semibold))
                        Spacer()
                    }
                    .foregroundStyle(AppTheme.textSecondary)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("expandSites-\(config.name)")

                if expanded {
                    VStack(alignment: .leading, spacing: 9) {
                        ForEach(Array(parsed.sites.enumerated()), id: \.offset) { index, site in
                            ConfigSiteRow(site: site)
                            if index < parsed.sites.count - 1 {
                                Divider().overlay(AppTheme.border.opacity(0.55))
                            }
                        }
                        if !parsed.warnings.isEmpty {
                            Text(parsed.warnings.joined(separator: "\n"))
                                .font(.system(size: 11))
                                .foregroundStyle(AppTheme.warning)
                                .padding(.top, 2)
                        }
                    }
                    .padding(12)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(AppTheme.background.opacity(0.6))
                    )
                }
            }
        }
    }
}

private struct ConfigSiteRow: View {
    let site: TVBoxSite

    var body: some View {
        HStack(alignment: .top, spacing: 9) {
            Image(systemName: site.compatibility.isSupported ? "checkmark.circle.fill" : "nosign")
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(site.compatibility.isSupported ? AppTheme.success : AppTheme.warning)
                .padding(.top, 1)

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 7) {
                    Text(site.name)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                        .lineLimit(1)
                    if let reason = site.compatibility.unsupportedReason {
                        StatusBadge(text: "不支持 · \(reason.code)", color: AppTheme.warning, background: AppTheme.warningSoft)
                    } else {
                        StatusBadge(text: "CMS JSON · 协议兼容", color: AppTheme.success, background: AppTheme.successSoft)
                    }
                    Spacer(minLength: 0)
                }
                if let reason = site.compatibility.unsupportedReason {
                    Text(reason.message)
                        .font(.system(size: 11.5))
                        .foregroundStyle(AppTheme.textSecondary)
                        .lineSpacing(2.5)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("type=\(site.type ?? "未声明") · api=\(site.api.isEmpty ? "（空）" : site.api)")
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(AppTheme.textTertiary)
                        .lineLimit(2)
                        .truncationMode(.middle)
                } else {
                    Text(site.api)
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(AppTheme.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
        }
    }
}

private struct RepositoryCardView: View {
    @EnvironmentObject private var model: AppModel
    let config: StoredConfiguration
    @Binding var pendingDelete: StoredConfiguration?

    private static let dateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "yyyy-MM-dd HH:mm"
        return formatter
    }()

    private var stats: RepositoryLoadSummary {
        model.aggregateStats(for: config.id)
    }

    private var childRows: [(config: StoredConfiguration, depth: Int)] {
        model.repositoryChildRows(for: config.id)
    }

    private var isRefreshing: Bool {
        model.refreshingConfigIDs.contains(config.id)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            topRow
            if let error = config.lastRefreshError {
                InlineBanner(
                    text: error,
                    icon: "exclamationmark.triangle.fill",
                    tint: AppTheme.danger,
                    background: AppTheme.dangerSoft,
                    onDismiss: nil,
                    accessibilityID: "configRefreshError-\(config.name)"
                )
            }
            actionRow
            Divider().overlay(AppTheme.border)
            childSection
        }
        .padding(16)
        .surfacePanel(cornerRadius: 16)
    }

    private var topRow: some View {
        HStack(alignment: .top, spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(AppTheme.accentSoft)
                Image(systemName: "square.stack.3d.up.fill")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(AppTheme.accent)
            }
            .frame(width: 38, height: 38)

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Text(config.name)
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                        .lineLimit(1)
                        .accessibilityIdentifier("configName-\(config.name)")
                    if config.enabled {
                        StatusBadge(text: "已启用", color: AppTheme.success, background: AppTheme.successSoft, icon: "checkmark.circle.fill")
                    } else {
                        StatusBadge(text: "已停用", color: AppTheme.textSecondary, background: AppTheme.surfaceElevated)
                    }
                    StatusBadge(text: "多仓配置", color: AppTheme.accent, background: AppTheme.accentSoft, icon: "square.stack.3d.up.fill")
                }
                Text(config.origin.displaySource)
                    .font(.system(size: 11.5, design: .monospaced))
                    .foregroundStyle(AppTheme.textTertiary)
                    .lineLimit(2)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
                Text("更新于 \(Self.dateFormatter.string(from: config.updatedAt))")
                    .font(.system(size: 10.5))
                    .foregroundStyle(AppTheme.textTertiary)
            }
            Spacer(minLength: 12)
            Toggle(isOn: Binding(
                get: { config.enabled },
                set: { model.setConfigEnabled(id: config.id, enabled: $0) }
            )) {
                Text("启用")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(AppTheme.textSecondary)
            }
            .toggleStyle(.switch)
            .controlSize(.small)
            .tint(AppTheme.accent)
            .help("启用或停用这个多仓配置及其全部子仓")
            .accessibilityIdentifier("configToggle-\(config.name)")
        }
    }

    private var actionRow: some View {
        HStack(spacing: 8) {
            StatusBadge(text: "共 \(stats.totalSites) 个站点", color: AppTheme.textSecondary, background: AppTheme.surfaceElevated)
            if stats.supportedSites == 0 && stats.unsupportedSites > 0 {
                StatusBadge(text: "0 个协议兼容", color: AppTheme.warning, background: AppTheme.warningSoft, icon: "exclamationmark.triangle.fill")
            } else {
                StatusBadge(text: "\(stats.supportedSites) 个协议兼容", color: AppTheme.success, background: AppTheme.successSoft, icon: "checkmark.circle.fill")
            }
            if stats.unsupportedSites > 0 {
                StatusBadge(text: "\(stats.unsupportedSites) 个不支持", color: AppTheme.warning, background: AppTheme.warningSoft, icon: "nosign")
            }
            StatusBadge(text: "\(stats.repoCount) 个子仓", color: AppTheme.textSecondary, background: AppTheme.surfaceElevated)
            if stats.failedRepoCount > 0 {
                StatusBadge(text: "\(stats.failedRepoCount) 个仓库加载失败", color: AppTheme.danger, background: AppTheme.dangerSoft, icon: "exclamationmark.triangle.fill")
            }
            Spacer(minLength: 8)
            Button {
                Task { await model.refreshConfig(id: config.id) }
            } label: {
                HStack(spacing: 6) {
                    if isRefreshing {
                        ProgressView().controlSize(.mini).tint(AppTheme.textPrimary)
                        Text("刷新中…")
                    } else {
                        Label("刷新", systemImage: "arrow.clockwise")
                    }
                }
            }
            .buttonStyle(SecondaryButtonStyle())
            .disabled(isRefreshing)
            .accessibilityIdentifier("refreshConfig-\(config.name)")

            Button {
                pendingDelete = config
            } label: {
                Label("删除", systemImage: "trash")
            }
            .buttonStyle(DangerButtonStyle())
            .disabled(isRefreshing)
            .accessibilityIdentifier("deleteConfig-\(config.name)")
        }
    }

    private var childSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "folder.fill")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(AppTheme.textSecondary)
                Text("子仓（\(childRows.count)）")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(AppTheme.textSecondary)
                Spacer()
            }
            if childRows.isEmpty {
                Text("尚未加载到子仓。配置为空或仍在加载，可点击刷新重新加载。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(AppTheme.textTertiary)
                    .accessibilityIdentifier("repoChildrenEmpty-\(config.name)")
            } else {
                VStack(alignment: .leading, spacing: 9) {
                    ForEach(Array(childRows.enumerated()), id: \.element.config.id) { index, row in
                        ChildRepoRow(child: row.config, depth: row.depth)
                        if index < childRows.count - 1 {
                            Divider().overlay(AppTheme.border.opacity(0.55))
                        }
                    }
                }
                .padding(12)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(AppTheme.background.opacity(0.6))
                )
            }
        }
    }
}

private struct ChildRepoRow: View {
    @EnvironmentObject private var model: AppModel
    let child: StoredConfiguration
    let depth: Int
    @State private var expanded = false

    private var parsed: TVBoxConfig? {
        model.parsedConfigs[child.id]
    }

    private var siteSummaryText: String {
        guard let parsed else { return "" }
        return "共 \(parsed.sites.count) · \(parsed.supportedSites.count) 兼容 · \(parsed.unsupportedSites.count) 不支持"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .top, spacing: 8) {
                if depth > 1 {
                    Spacer().frame(width: CGFloat(depth - 1) * 14)
                }
                Image(systemName: child.lastRefreshError != nil ? "exclamationmark.triangle.fill" : (child.isRepository ? "folder.fill" : "doc.text.fill"))
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(child.lastRefreshError != nil ? AppTheme.danger : (child.isRepository ? AppTheme.accent : AppTheme.textSecondary))
                    .padding(.top, 2)

                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text(child.name)
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(AppTheme.textPrimary)
                            .lineLimit(1)
                            .accessibilityIdentifier("childRepoName-\(child.name)")
                        StatusBadge(
                            text: child.isRepository ? "多仓" : "子仓",
                            color: child.isRepository ? AppTheme.accent : AppTheme.textSecondary,
                            background: child.isRepository ? AppTheme.accentSoft : AppTheme.surfaceElevated
                        )
                        if !child.enabled {
                            StatusBadge(text: "已停用", color: AppTheme.textSecondary, background: AppTheme.surfaceElevated)
                        }
                        if let parsed {
                            if parsed.supportedSites.isEmpty && !parsed.unsupportedSites.isEmpty {
                                StatusBadge(text: "0 协议兼容", color: AppTheme.warning, background: AppTheme.warningSoft, icon: "exclamationmark.triangle.fill")
                            } else {
                                StatusBadge(text: "\(parsed.supportedSites.count) 兼容", color: AppTheme.success, background: AppTheme.successSoft)
                            }
                            if !parsed.unsupportedSites.isEmpty {
                                StatusBadge(text: "\(parsed.unsupportedSites.count) 不支持", color: AppTheme.warning, background: AppTheme.warningSoft)
                            }
                        }
                        Spacer(minLength: 4)
                        if let parsed, !parsed.sites.isEmpty {
                            Button {
                                withAnimation(.easeInOut(duration: 0.16)) { expanded.toggle() }
                            } label: {
                                Text(expanded ? "收起站点" : "站点详情（\(parsed.sites.count)）")
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundStyle(AppTheme.accent)
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("expandChildSites-\(child.name)")
                        }
                    }
                    Text(child.sourceURL ?? child.origin.displaySource)
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(AppTheme.textTertiary)
                        .lineLimit(2)
                        .truncationMode(.middle)
                        .textSelection(.enabled)
                    if let error = child.lastRefreshError {
                        HStack(alignment: .top, spacing: 5) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(.system(size: 9.5, weight: .semibold))
                            Text(error)
                                .font(.system(size: 11))
                                .lineSpacing(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .foregroundStyle(AppTheme.danger)
                        .accessibilityIdentifier("repoChildError-\(child.name)")
                    } else if let parsed, expanded {
                        VStack(alignment: .leading, spacing: 8) {
                            ForEach(Array(parsed.sites.enumerated()), id: \.offset) { index, site in
                                ConfigSiteRow(site: site)
                                if index < parsed.sites.count - 1 {
                                    Divider().overlay(AppTheme.border.opacity(0.55))
                                }
                            }
                            if !parsed.warnings.isEmpty {
                                Text(parsed.warnings.joined(separator: "\n"))
                                    .font(.system(size: 11))
                                    .foregroundStyle(AppTheme.warning)
                            }
                        }
                        .padding(10)
                        .background(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .fill(AppTheme.background.opacity(0.7))
                        )
                    }
                }
            }
        }
    }
}
