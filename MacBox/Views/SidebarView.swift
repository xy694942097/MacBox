import SwiftUI

struct SidebarView: View {
    @EnvironmentObject private var model: AppModel
    @State private var filterInput = ""
    @State private var showAppearanceSettings = false
    @State private var searchDebounceTask: Task<Void, Never>?

    var body: some View {
        Group {
            if model.libraryPreferences.sidebarCollapsed {
                collapsedRail
            } else {
                expandedSidebar
            }
        }
        .background(AppTheme.sidebar)
    }

    // MARK: - Expanded sidebar

    private var expandedSidebar: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            if showAppearanceSettings {
                AppearanceSettingsView(onClose: { showAppearanceSettings = false })
                    .environmentObject(model)
                    .padding(.horizontal, 10)
                    .padding(.bottom, 10)
            }
            navigation
            Divider().overlay(AppTheme.border).padding(.horizontal, 12).padding(.vertical, 10)
            sitesHeader
            controls
            Divider().overlay(AppTheme.border).padding(.top, 8)
            sitesList
            Divider().overlay(AppTheme.border)
            footer
        }
        .onAppear {
            if filterInput.isEmpty, !model.siteSearchQuery.isEmpty {
                filterInput = model.siteSearchQuery
            }
        }
        .onDisappear {
            searchDebounceTask?.cancel()
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            BrandMark(size: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text("MacBox")
                    .font(.system(size: 18, weight: .bold, design: .rounded))
                    .foregroundStyle(AppTheme.textPrimary)
                Text("本地影视播放器")
                    .font(.system(size: 10.5))
                    .foregroundStyle(AppTheme.textSecondary)
            }
            Spacer(minLength: 4)
            AppearanceMenuButton(isSelected: showAppearanceSettings) {
                showAppearanceSettings.toggle()
            }
            Button {
                model.toggleSidebarCollapsed()
            } label: {
                Image(systemName: "sidebar.leading")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(AppTheme.textSecondary)
                    .frame(width: 28, height: 28)
                    .background(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .fill(AppTheme.surface)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .strokeBorder(AppTheme.border, lineWidth: 1)
                    )
            }
            .buttonStyle(.plain)
            .help("收起侧栏为窄栏")
            .accessibilityLabel("收起侧栏")
            .accessibilityIdentifier("sidebarCollapseButton")
        }
        .padding(.horizontal, 14)
        .padding(.top, 16)
        .padding(.bottom, 12)
    }

    private var navigation: some View {
        VStack(spacing: 4) {
            SidebarNavButton(
                icon: "rectangle.stack.fill",
                title: "浏览",
                badge: nil,
                selected: model.section == .browse,
                identifier: "navBrowseButton"
            ) {
                model.showBrowse()
            }
            SidebarNavButton(
                icon: "slider.horizontal.3",
                title: "配置管理",
                badge: "\(model.state.configurations.filter { $0.parentID == nil }.count)",
                selected: model.section == .configs,
                identifier: "configManagerButton"
            ) {
                model.showConfigManager()
            }
        }
        .padding(.horizontal, 10)
    }

    private var sitesHeader: some View {
        let sites = model.availableSites
        let supported = sites.filter { $0.site.compatibility.isSupported }.count
        let unsupported = sites.count - supported
        return HStack(spacing: 6) {
            Text("站点")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(AppTheme.textTertiary)
                .textCase(.uppercase)
                .tracking(0.8)
            Spacer(minLength: 4)
            if !sites.isEmpty {
                Text("\(supported) 协议兼容 · \(unsupported) 不支持")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(AppTheme.textTertiary)
                    .lineLimit(1)
                    .accessibilityIdentifier("siteSummaryText")
            }
        }
        .padding(.horizontal, 14)
        .padding(.bottom, 6)
    }

    private var controls: some View {
        let counts = model.sidebarFilterCounts()
        let effective = model.effectiveSiteFilter()
        return VStack(alignment: .leading, spacing: 7) {
            filterSearchField
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 4) {
                    SiteFilterChip(
                        title: "可用",
                        count: counts.available,
                        selected: effective == .available,
                        identifier: "siteFilter-available",
                        tint: AppTheme.success
                    ) { model.setSiteFilter(.available) }
                    SiteFilterChip(
                        title: "全部",
                        count: counts.all,
                        selected: effective == .all,
                        identifier: "siteFilter-all",
                        tint: AppTheme.accent
                    ) { model.setSiteFilter(.all) }
                    SiteFilterChip(
                        title: "不支持",
                        count: counts.unsupported,
                        selected: effective == .unsupported,
                        identifier: "siteFilter-unsupported",
                        tint: AppTheme.warning
                    ) { model.setSiteFilter(.unsupported) }
                    SiteFilterChip(
                        title: "已隐藏",
                        count: counts.hidden,
                        selected: effective == .hidden,
                        identifier: "siteFilter-hidden",
                        tint: AppTheme.textSecondary
                    ) { model.setSiteFilter(.hidden) }
                }
            }
            HStack(spacing: 4) {
                Text("排序")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(AppTheme.textTertiary)
                SortChip(title: "手动", selected: model.libraryPreferences.sortMode == .manual, identifier: "siteSort-manual") {
                    model.setSortMode(.manual)
                }
                SortChip(title: "名称", selected: model.libraryPreferences.sortMode == .name, identifier: "siteSort-name") {
                    model.setSortMode(.name)
                }
                SortChip(title: "可用", selected: model.libraryPreferences.sortMode == .availability, identifier: "siteSort-availability") {
                    model.setSortMode(.availability)
                }
                Spacer(minLength: 0)
            }
            if effective != model.siteFilterMode {
                Text("当前配置没有协议兼容站点，已显示全部站点")
                    .font(.system(size: 10))
                    .foregroundStyle(AppTheme.warning.opacity(0.9))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("siteFilterFallbackHint")
            }
        }
        .padding(.horizontal, 10)
        .padding(.bottom, 4)
    }

    private var filterSearchField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(AppTheme.textTertiary)
            TextField("筛选站点名称或域名", text: $filterInput)
                .textFieldStyle(.plain)
                .font(.system(size: 12))
                .foregroundStyle(AppTheme.textPrimary)
                .accessibilityIdentifier("siteFilterField")
                .onSubmit { applyFilterImmediately(filterInput) }
                .onChange(of: filterInput) { _, newValue in
                    scheduleFilterUpdate(newValue)
                }
            if !filterInput.isEmpty {
                Button {
                    filterInput = ""
                    applyFilterImmediately("")
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 11))
                        .foregroundStyle(AppTheme.textTertiary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("清空筛选")
                .accessibilityIdentifier("siteFilterClearButton")
            }
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(AppTheme.surface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(AppTheme.border, lineWidth: 1)
        )
    }

    private func scheduleFilterUpdate(_ value: String) {
        searchDebounceTask?.cancel()
        let pending = value
        searchDebounceTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 220_000_000)
            guard !Task.isCancelled else { return }
            model.setSiteSearchQuery(pending)
        }
    }

    private func applyFilterImmediately(_ value: String) {
        searchDebounceTask?.cancel()
        model.setSiteSearchQuery(value)
    }

    private var sitesList: some View {
        let effectiveFilter = model.effectiveSiteFilter()
        let groups = model.sidebarGroups(filter: effectiveFilter, query: model.siteSearchQuery)
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 3) {
                if model.state.configurations.isEmpty {
                    sidebarEmptyHint(
                        icon: "tray.and.arrow.down",
                        text: "还没有配置文件。添加远程配置或导入本地 JSON 后，站点会出现在这里。"
                    )
                } else if model.availableSites.isEmpty {
                    sidebarEmptyHint(
                        icon: "pause.circle",
                        text: "当前没有启用的站点。请到配置管理启用配置，或检查配置里是否包含 sites。"
                    )
                } else if groups.isEmpty {
                    sidebarEmptyHint(
                        icon: "line.3.horizontal.decrease.circle",
                        text: emptyFilterHint(effectiveFilter)
                    )
                } else {
                    ForEach(groups) { group in
                        SiteGroupSection(
                            group: group,
                            filter: effectiveFilter,
                            query: model.siteSearchQuery
                        )
                    }
                }
            }
            .padding(.horizontal, 6)
            .padding(.top, 6)
            .padding(.bottom, 12)
        }
        .frame(maxHeight: .infinity)
        .accessibilityIdentifier("siteListScroll")
    }

    private func emptyFilterHint(_ filter: SiteFilterMode) -> String {
        let query = model.siteSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        if !query.isEmpty {
            return "没有匹配「\(query)」的站点。可以清空筛选或切换到“全部”。"
        }
        switch filter {
        case .available:
            return "当前没有未隐藏的可用站点。可切换到“全部”或“已隐藏”查看。"
        case .unsupported:
            return "没有不支持的站点。"
        case .hidden:
            return "没有已隐藏的站点或仓库。"
        case .all:
            return "当前没有可显示的站点。"
        }
    }

    private func sidebarEmptyHint(icon: String, text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Image(systemName: icon)
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(AppTheme.accent)
            Text(text)
                .font(.system(size: 11.5))
                .foregroundStyle(AppTheme.textSecondary)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .surfacePanel(cornerRadius: 10, fill: AppTheme.surface, border: AppTheme.border)
        .padding(.top, 4)
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("不内置闭源爬虫或影视内容；只加载兼容的 HTTP CMS JSON 站点。")
                .font(.system(size: 10))
                .foregroundStyle(AppTheme.textTertiary)
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button {
                    model.openAddRemoteSheet()
                } label: {
                    Label("添加配置", systemImage: "plus")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(PrimaryButtonStyle())
                .accessibilityIdentifier("sidebarAddConfigButton")

                Button {
                    model.openLocalImporter()
                } label: {
                    Image(systemName: "square.and.arrow.down")
                        .font(.system(size: 12, weight: .semibold))
                }
                .buttonStyle(SecondaryButtonStyle())
                .help("导入本地 JSON 配置")
                .accessibilityLabel("导入本地 JSON")
                .accessibilityIdentifier("sidebarImportButton")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 11)
    }

    // MARK: - Collapsed rail

    private var collapsedRail: some View {
        VStack(spacing: 10) {
            Button {
                model.toggleSidebarCollapsed()
            } label: {
                Image(systemName: "sidebar.leading")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(AppTheme.textSecondary)
                    .frame(width: 34, height: 30)
                    .background(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(AppTheme.surface)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(AppTheme.border, lineWidth: 1)
                    )
            }
            .buttonStyle(.plain)
            .help("展开侧栏")
            .accessibilityLabel("展开侧栏")
            .accessibilityIdentifier("sidebarExpandButton")

            BrandMark(size: 30)
                .padding(.bottom, 2)

            Divider().overlay(AppTheme.border).padding(.horizontal, 10)

            CollapsedRailButton(
                icon: "rectangle.stack.fill",
                label: "浏览",
                selected: model.section == .browse,
                identifier: "navBrowseButton"
            ) {
                model.showBrowse()
            }
            CollapsedRailButton(
                icon: "slider.horizontal.3",
                label: "配置管理",
                selected: model.section == .configs,
                identifier: "configManagerButton"
            ) {
                model.showConfigManager()
            }

            Spacer(minLength: 8)

            Divider().overlay(AppTheme.border).padding(.horizontal, 10)

            AppearanceMenuButton(isSelected: showAppearanceSettings) {
                showAppearanceSettings = true
                if model.libraryPreferences.sidebarCollapsed {
                    model.toggleSidebarCollapsed()
                }
            }

            Button {
                model.openAddRemoteSheet()
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(AppTheme.accentOn)
                    .frame(width: 34, height: 32)
                    .background(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(AppTheme.accent)
                    )
            }
            .buttonStyle(.plain)
            .help("添加配置")
            .accessibilityLabel("添加配置")
            .accessibilityIdentifier("sidebarAddConfigButton")

            Button {
                model.openLocalImporter()
            } label: {
                Image(systemName: "square.and.arrow.down")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(AppTheme.textSecondary)
                    .frame(width: 34, height: 30)
                    .background(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(AppTheme.surface)
                    )
            }
            .buttonStyle(.plain)
            .help("导入本地 JSON 配置")
            .accessibilityLabel("导入本地 JSON")
            .accessibilityIdentifier("sidebarImportButton")
        }
        .padding(.vertical, 12)
        .frame(maxHeight: .infinity, alignment: .top)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("collapsedSidebar")
    }
}

// MARK: - Group section

private struct SiteGroupSection: View {
    @EnvironmentObject private var model: AppModel
    let group: SidebarSiteGroup
    let filter: SiteFilterMode
    let query: String

    private var nameToken: String {
        let trimmed = group.configuration.name.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? String(group.configuration.id.uuidString.prefix(8)) : trimmed
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            header
            if let error = group.configuration.lastRefreshError {
                HStack(alignment: .top, spacing: 4) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 9, weight: .semibold))
                    Text(error)
                        .font(.system(size: 10))
                        .lineLimit(3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .foregroundStyle(AppTheme.danger)
                .padding(.horizontal, 9)
                .padding(.vertical, 3)
                .accessibilityIdentifier("repo-error-\(nameToken)")
            }
            if !group.isHiddenRepo {
                if group.isCollapsed {
                    Text("已折叠 · \(group.entries.count) 个站点")
                        .font(.system(size: 10))
                        .foregroundStyle(AppTheme.textTertiary)
                        .padding(.leading, 24)
                        .padding(.vertical, 3)
                        .accessibilityIdentifier("repo-collapsed-\(nameToken)")
                } else {
                    ForEach(Array(group.entries.enumerated()), id: \.offset) { index, entry in
                        SiteRowView(
                            entry: entry,
                            selected: model.section == .browse && model.selectedSiteEntryID == entry.id,
                            filter: filter,
                            sortMode: model.libraryPreferences.sortMode,
                            canMoveUp: index > 0,
                            canMoveDown: index + 1 < group.entries.count,
                            visibleEntries: group.entries
                        )
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var header: some View {
        if group.isHiddenRepo {
            HStack(spacing: 5) {
                Image(systemName: "eye.slash")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(AppTheme.textTertiary)
                    .frame(width: 14)
                VStack(alignment: .leading, spacing: 1) {
                    Text(group.configuration.name)
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(AppTheme.textSecondary)
                        .lineLimit(1)
                    Text("已隐藏仓 · \(group.totalSupported) 可用 · \(group.totalUnsupported) 不支持")
                        .font(.system(size: 9.5))
                        .foregroundStyle(AppTheme.textTertiary)
                        .lineLimit(1)
                }
                Spacer(minLength: 2)
                Button("恢复仓") {
                    if let hiddenID = group.hiddenRepoID {
                        model.restoreRepo(hiddenID)
                    } else {
                        model.restoreRepo(group.id)
                    }
                }
                .buttonStyle(.plain)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(AppTheme.accent)
                .padding(.horizontal, 6)
                .padding(.vertical, 3)
                .background(
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(AppTheme.accentSoft)
                )
                .accessibilityIdentifier("repo-restore-\(nameToken)")
            }
            .padding(.horizontal, 6)
            .padding(.top, 7)
            .padding(.bottom, 3)
            .help(group.rootName.map { "多仓来源：\($0)" } ?? group.configuration.name)
        } else {
            HStack(spacing: 4) {
                Button {
                    model.toggleRepoCollapsed(group.id)
                } label: {
                    Image(systemName: group.isCollapsed ? "chevron.right" : "chevron.down")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(AppTheme.textTertiary)
                        .frame(width: 16, height: 18)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(group.isCollapsed ? "展开仓库" : "折叠仓库")
                .accessibilityLabel(group.isCollapsed ? "展开仓库 \(group.configuration.name)" : "折叠仓库 \(group.configuration.name)")
                .accessibilityIdentifier("repo-collapse-\(nameToken)")

                VStack(alignment: .leading, spacing: 1) {
                    Text(group.configuration.name)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(AppTheme.textSecondary)
                        .lineLimit(1)
                    Text("\(group.totalSupported) 可用 · \(group.totalUnsupported) 不支持")
                        .font(.system(size: 9.5))
                        .foregroundStyle(AppTheme.textTertiary)
                        .lineLimit(1)
                }
                Spacer(minLength: 2)
                if filter != .hidden {
                    Button {
                        model.hideRepo(group.id)
                    } label: {
                        Image(systemName: "eye.slash")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(AppTheme.textTertiary)
                            .frame(width: 20, height: 20)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help("隐藏仓库 \(group.configuration.name)")
                    .accessibilityLabel("隐藏仓库 \(group.configuration.name)")
                    .accessibilityIdentifier("repo-hide-\(nameToken)")
                }
            }
            .padding(.leading, 4)
            .padding(.trailing, 6)
            .padding(.top, 7)
            .padding(.bottom, 2)
            .help(group.rootName.map { "多仓来源：\($0) · \(group.configuration.name)" } ?? group.configuration.name)
        }
    }
}

// MARK: - Site row

private struct SiteRowView: View {
    @EnvironmentObject private var model: AppModel
    let entry: SiteEntry
    let selected: Bool
    let filter: SiteFilterMode
    let sortMode: SiteSortMode
    let canMoveUp: Bool
    let canMoveDown: Bool
    let visibleEntries: [SiteEntry]

    @State private var hovering = false

    private var isSupported: Bool {
        entry.site.compatibility.isSupported
    }

    private var keyToken: String {
        let key = entry.site.key.isEmpty ? entry.site.name : entry.site.key
        return key.replacingOccurrences(of: "/", with: "_")
    }

    var body: some View {
        HStack(spacing: 1) {
            if filter == .hidden {
                rowContent
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel(accessibilityLabelText)
                    .accessibilityIdentifier(siteRowIdentifier)
            } else {
                Button {
                    model.selectSite(entry)
                } label: {
                    rowContent
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(siteRowIdentifier)
                .accessibilityLabel(accessibilityLabelText)
            }
            rowActions
        }
        .padding(.leading, 4)
        .padding(.trailing, 4)
        .padding(.vertical, 4)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(selected ? AppTheme.accentSoft : (hovering ? AppTheme.surface : Color.clear))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .strokeBorder(selected ? AppTheme.accentBorder : Color.clear, lineWidth: 1)
        )
        .onHover { hovering = $0 }
    }

    private var rowContent: some View {
        HStack(spacing: 7) {
            ZStack {
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .fill(isSupported ? AppTheme.accentSoft : AppTheme.warningSoft)
                Image(systemName: isSupported ? "play.rectangle.fill" : "nosign")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(isSupported ? AppTheme.accent : AppTheme.warning)
            }
            .frame(width: 26, height: 26)

            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Text(entry.site.name)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(isSupported ? AppTheme.textPrimary : AppTheme.textSecondary)
                        .lineLimit(1)
                    Spacer(minLength: 2)
                    if !isSupported {
                        StatusBadge(
                            text: "不支持",
                            color: AppTheme.warning,
                            background: AppTheme.warningSoft
                        )
                    }
                }
                Text(entry.site.compatibility.summaryText)
                    .font(.system(size: 9.5))
                    .foregroundStyle(isSupported ? AppTheme.textTertiary : AppTheme.warning.opacity(0.85))
                    .lineLimit(1)
            }
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private var rowActions: some View {
        if filter == .hidden {
            Button {
                model.restoreSite(entry)
            } label: {
                Image(systemName: "arrow.uturn.backward")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(AppTheme.accent)
                    .frame(width: 20, height: 22)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("恢复站点 \(entry.site.name)")
            .accessibilityLabel("恢复站点 \(entry.site.name)")
            .accessibilityIdentifier("site-restore-\(keyToken)")
        } else {
            if sortMode == .manual {
                Button {
                    model.moveSite(entry, direction: .up, visibleEntries: visibleEntries)
                } label: {
                    Image(systemName: "chevron.up")
                        .font(.system(size: 8.5, weight: .bold))
                        .foregroundStyle(canMoveUp ? AppTheme.textSecondary : AppTheme.textTertiary.opacity(0.4))
                        .frame(width: 17, height: 22)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canMoveUp)
                .help("上移")
                .accessibilityLabel("上移 \(entry.site.name)")
                .accessibilityIdentifier("site-move-up-\(keyToken)")

                Button {
                    model.moveSite(entry, direction: .down, visibleEntries: visibleEntries)
                } label: {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 8.5, weight: .bold))
                        .foregroundStyle(canMoveDown ? AppTheme.textSecondary : AppTheme.textTertiary.opacity(0.4))
                        .frame(width: 17, height: 22)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canMoveDown)
                .help("下移")
                .accessibilityLabel("下移 \(entry.site.name)")
                .accessibilityIdentifier("site-move-down-\(keyToken)")
            }
            Button {
                model.hideSite(entry)
            } label: {
                Image(systemName: "eye.slash")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(AppTheme.textTertiary)
                    .frame(width: 20, height: 22)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("隐藏站点 \(entry.site.name)")
            .accessibilityLabel("隐藏站点 \(entry.site.name)")
            .accessibilityIdentifier("site-hide-\(keyToken)")
        }
    }

    private var siteRowIdentifier: String {
        "site-row-\(keyToken)"
    }

    private var accessibilityLabelText: String {
        if let reason = entry.site.compatibility.unsupportedReason {
            return "\(entry.site.name)，不支持：\(reason.code)"
        }
        return "\(entry.site.name)，协议兼容"
    }
}

// MARK: - Small components

private struct SiteFilterChip: View {
    let title: String
    let count: Int
    let selected: Bool
    let identifier: String
    let tint: Color
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 3) {
                Text(title)
                    .font(.system(size: 10.5, weight: selected ? .semibold : .medium))
                Text("\(count)")
                    .font(.system(size: 9.5, weight: .semibold, design: .rounded))
                    .opacity(0.85)
            }
            .foregroundStyle(selected ? tint : AppTheme.textSecondary)
            .padding(.horizontal, 7)
            .padding(.vertical, 4)
            .background(
                Capsule(style: .continuous)
                    .fill(selected ? tint.opacity(0.18) : AppTheme.surface)
            )
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(selected ? tint.opacity(0.5) : AppTheme.border, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title) \(count)")
        .accessibilityIdentifier(identifier)
    }
}

private struct SortChip: View {
    let title: String
    let selected: Bool
    let identifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 10, weight: selected ? .semibold : .medium))
                .foregroundStyle(selected ? AppTheme.accent : AppTheme.textTertiary)
                .padding(.horizontal, 6)
                .padding(.vertical, 3)
                .background(
                    RoundedRectangle(cornerRadius: 5, style: .continuous)
                        .fill(selected ? AppTheme.accentSoft : Color.clear)
                )
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier)
    }
}

private struct SidebarNavButton: View {
    let icon: String
    let title: String
    let badge: String?
    let selected: Bool
    let identifier: String
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: icon)
                    .font(.system(size: 13, weight: .semibold))
                    .frame(width: 18)
                    .foregroundStyle(selected ? AppTheme.accent : AppTheme.textSecondary)
                Text(title)
                    .font(.system(size: 13, weight: selected ? .semibold : .medium))
                    .foregroundStyle(selected ? AppTheme.textPrimary : AppTheme.textSecondary)
                Spacer()
                if let badge {
                    Text(badge)
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(selected ? AppTheme.accent : AppTheme.textSecondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(selected ? AppTheme.accentSoft : AppTheme.surfaceElevated))
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(selected ? AppTheme.accentSoft : (hovering ? AppTheme.surface : Color.clear))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .strokeBorder(selected ? AppTheme.accentBorder : Color.clear, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityIdentifier(identifier)
    }
}

private struct CollapsedRailButton: View {
    let icon: String
    let label: String
    let selected: Bool
    let identifier: String
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(selected ? AppTheme.accent : AppTheme.textSecondary)
                .frame(width: 38, height: 34)
                .background(
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(selected ? AppTheme.accentSoft : (hovering ? AppTheme.surface : Color.clear))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .strokeBorder(selected ? AppTheme.accentBorder : Color.clear, lineWidth: 1)
                )
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(label)
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }
}
