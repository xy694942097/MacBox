import SwiftUI

struct BrowseContainerView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        Group {
            switch model.route {
            case .detail:
                if model.detailSummary != nil {
                    DetailView()
                } else {
                    listContent
                }
            case .player:
                if let playback = model.playback {
                    PlayerView(context: playback)
                } else {
                    listContent
                }
            case .list:
                listContent
            }
        }
    }

    @ViewBuilder
    private var listContent: some View {
        if model.state.configurations.isEmpty {
            OnboardingView()
        } else if model.availableSites.isEmpty {
            NoAvailableSitesView()
        } else if let entry = model.selectedEntry {
            SiteBrowserView(entry: entry)
        } else if model.totalSupportedSiteCount == 0 && !model.availableSites.isEmpty {
            NoCompatibleSitesView()
        } else {
            EmptyStateView(
                icon: "play.rectangle.on.rectangle",
                title: "选择一个站点",
                message: "从左侧站点列表选择要浏览的站点，或前往配置管理检查配置是否启用。",
                actionTitle: "打开配置管理",
                action: { model.showConfigManager() },
                accessibilityID: "noSiteSelected"
            )
        }
    }
}

struct OnboardingView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        ScrollView {
            VStack(spacing: 22) {
                VStack(spacing: 14) {
                    BrandMark(size: 62)
                    Text("欢迎使用 MacBox")
                        .font(.system(size: 30, weight: .bold, design: .rounded))
                        .foregroundStyle(AppTheme.textPrimary)
                        .accessibilityIdentifier("onboardingTitle")
                    Text("TVBox 兼容的 macOS 影视播放器 · 自动加载实测可用真实源，可自行修改配置")
                        .font(.system(size: 14))
                        .foregroundStyle(AppTheme.textSecondary)
                }

                HStack(spacing: 12) {
                    Button {
                        model.openAddRemoteSheet()
                    } label: {
                        Label("添加远程配置", systemImage: "link")
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .accessibilityIdentifier("onboardingAddRemoteButton")

                    Button {
                        model.openLocalImporter()
                    } label: {
                        Label("导入本地 JSON", systemImage: "square.and.arrow.down")
                    }
                    .buttonStyle(SecondaryButtonStyle())
                    .accessibilityIdentifier("onboardingImportButton")
                }

                VStack(alignment: .leading, spacing: 16) {
                    capabilityRow(
                        icon: "checkmark.circle.fill",
                        tint: AppTheme.success,
                        title: "协议支持",
                        text: "常见 TVBox JSON 的 sites 解析；type=1 的 HTTP 苹果 CMS JSON 接口（分类、列表、搜索、详情、选集）；直接 MP4 与 M3U8 播放。"
                    )
                    Divider().overlay(AppTheme.border)
                    capabilityRow(
                        icon: "nosign",
                        tint: AppTheme.warning,
                        title: "明确不支持",
                        text: "csp_、JAR/DEX、Python spider、XML 苹果 CMS 接口以及其他特殊解析器会在站点列表中标记为“不支持”并说明原因，不会被当作可播放站点加载。"
                    )
                    Divider().overlay(AppTheme.border)
                    capabilityRow(
                        icon: "hand.raised.fill",
                        tint: AppTheme.info,
                        title: "配置与来源",
                        text: "首次启动会自动加载内置的公开真实源配置（仅含兼容的 HTTP 苹果 CMS JSON 站点）。你也可以添加远程配置 URL 或导入本地 JSON，所有配置保存在本机，可随时停用、刷新或删除。"
                    )
                }
                .padding(20)
                .frame(maxWidth: 650, alignment: .leading)
                .surfacePanel(cornerRadius: 16)

                Text("之后可以在左侧“配置管理”中随时刷新、停用、删除，或添加新的配置。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(AppTheme.textTertiary)
            }
            .padding(.horizontal, 34)
            .padding(.vertical, 44)
            .frame(maxWidth: .infinity)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func capabilityRow(icon: String, tint: Color, title: String, text: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 20)
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(AppTheme.textPrimary)
                Text(text)
                    .font(.system(size: 12.5))
                    .foregroundStyle(AppTheme.textSecondary)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct NoAvailableSitesView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        VStack(spacing: 14) {
            EmptyStateView(
                icon: "pause.circle",
                title: "没有可浏览的站点",
                message: noSitesMessage,
                actionTitle: "打开配置管理",
                action: { model.showConfigManager() },
                accessibilityID: "noSitesState"
            )
            Button {
                model.openAddRemoteSheet()
            } label: {
                Label("添加远程配置", systemImage: "plus")
            }
            .buttonStyle(SecondaryButtonStyle())
            .accessibilityIdentifier("noSitesAddConfigButton")
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var noSitesMessage: String {
        if model.state.configurations.allSatisfy({ !$0.enabled }) {
            return "已有配置文件，但全部处于停用状态。请到配置管理启用至少一个配置。"
        }
        return "已启用的配置里没有解析到 sites 站点，或配置文件本身存在解析错误。请到配置管理查看详情。"
    }
}

struct NoCompatibleSitesView: View {
    @EnvironmentObject private var model: AppModel

    private var unsupportedCount: Int {
        model.availableSites.filter { !$0.site.compatibility.isSupported }.count
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                VStack(spacing: 12) {
                    ZStack {
                        Circle()
                            .fill(AppTheme.warningSoft)
                            .frame(width: 64, height: 64)
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.system(size: 26, weight: .semibold))
                            .foregroundStyle(AppTheme.warning)
                    }
                    Text("没有协议兼容的站点")
                        .font(.system(size: 24, weight: .bold))
                        .foregroundStyle(AppTheme.textPrimary)
                    Text("当前启用的配置共 \(model.availableSites.count) 个站点，其中 \(unsupportedCount) 个不支持，0 个协议兼容。应用不会把不支持的站点当作可播放源自动选中。")
                        .font(.system(size: 13))
                        .foregroundStyle(AppTheme.textSecondary)
                        .multilineTextAlignment(.center)
                        .lineSpacing(3)
                        .frame(maxWidth: 520)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("左侧已临时显示全部站点；点击任意“不支持”站点可以查看具体原因。也可以前往配置管理添加包含 type=1 HTTP 苹果 CMS JSON 接口的配置。")
                        .font(.system(size: 12))
                        .foregroundStyle(AppTheme.textTertiary)
                        .multilineTextAlignment(.center)
                        .lineSpacing(2.5)
                        .frame(maxWidth: 520)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 10) {
                        Button {
                            model.setSiteFilter(.unsupported)
                        } label: {
                            Label("只看不支持原因", systemImage: "nosign")
                        }
                        .buttonStyle(SecondaryButtonStyle())
                        .accessibilityIdentifier("noCompatibleFilterUnsupportedButton")

                        Button {
                            model.showConfigManager()
                        } label: {
                            Label("打开配置管理", systemImage: "gearshape")
                        }
                        .buttonStyle(PrimaryButtonStyle())
                        .accessibilityIdentifier("noCompatibleOpenConfigButton")
                    }
                    .padding(.top, 2)
                }
                .padding(28)
                .frame(maxWidth: 680)
                .surfacePanel(cornerRadius: 16, border: AppTheme.warning.opacity(0.35))
            }
            .padding(.horizontal, 26)
            .padding(.vertical, 36)
            .frame(maxWidth: .infinity)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("noCompatibleSitesState")
    }
}

struct SiteBrowserView: View {
    @EnvironmentObject private var model: AppModel
    let entry: SiteEntry
    @FocusState private var searchFocused: Bool

    private var isWoggSite: Bool {
        if case .woggCloud = entry.site.compatibility { return true }
        return false
    }

    var body: some View {
        VStack(spacing: 0) {
            header

            if let reason = entry.site.compatibility.unsupportedReason {
                UnsupportedSiteView(entry: entry, reason: reason)
            } else {
                searchBar
                if isWoggSite {
                    woggHintBar
                } else {
                    categoriesBar
                }
                Divider().overlay(AppTheme.border).padding(.horizontal, 26)
                if isWoggSite {
                    woggListArea
                } else {
                    listArea
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 9) {
                    Text(entry.site.name)
                        .font(.system(size: 22, weight: .bold))
                        .foregroundStyle(AppTheme.textPrimary)
                        .lineLimit(1)
                        .accessibilityIdentifier("siteTitle")
                    if entry.site.compatibility.isSupported {
                        StatusBadge(
                            text: entry.site.compatibility.badgeText,
                            color: isWoggSite ? AppTheme.info : AppTheme.success,
                            background: isWoggSite ? AppTheme.infoSoft : AppTheme.successSoft,
                            icon: isWoggSite ? "cloud.fill" : "checkmark.circle.fill"
                        )
                    } else {
                        StatusBadge(text: "不支持", color: AppTheme.warning, background: AppTheme.warningSoft, icon: "exclamationmark.triangle.fill")
                    }
                }
                Text("\(entry.configurationName) · \(entry.site.compatibility.summaryText)")
                    .font(.system(size: 11.5))
                    .foregroundStyle(AppTheme.textTertiary)
                    .lineLimit(1)
            }
            Spacer()
            if isWoggSite {
                Button {
                    model.openQuarkLogin()
                } label: {
                    Label(
                        model.isQuarkLoggedIn ? "夸克网盘已登录" : "夸克网盘登录",
                        systemImage: model.isQuarkLoggedIn ? "checkmark.seal.fill" : "qrcode"
                    )
                }
                .buttonStyle(GhostButtonStyle(tint: model.isQuarkLoggedIn ? AppTheme.success : AppTheme.textPrimary))
                .help("在本机生成夸克官方登录二维码并轮询扫码结果")
                .accessibilityIdentifier("quarkLoginButton")
            }
            Button {
                model.showConfigManager()
            } label: {
                Label("配置管理", systemImage: "gearshape")
            }
            .buttonStyle(GhostButtonStyle())
            .accessibilityIdentifier("headerConfigButton")
        }
        .padding(.horizontal, 26)
        .padding(.top, 22)
        .padding(.bottom, 16)
    }

    private var searchBar: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 9) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(AppTheme.textSecondary)
                TextField(isWoggSite ? "搜索影片名称开始搜索，例如：古乐风华录" : "搜索影片名称，按回车开始搜索", text: $model.searchText)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13.5))
                    .foregroundStyle(AppTheme.textPrimary)
                    .focused($searchFocused)
                    .onSubmit { model.submitSearch() }
                    .accessibilityIdentifier("searchField")
                if !model.searchText.isEmpty {
                    Button {
                        if model.activeSearchQuery != nil || model.searchValidationError != nil {
                            model.clearSearch()
                        } else {
                            model.searchText = ""
                        }
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 13))
                            .foregroundStyle(AppTheme.textTertiary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("清空搜索")
                    .accessibilityIdentifier("clearSearchButton")
                }
                Button("搜索") {
                    model.submitSearch()
                }
                .buttonStyle(PrimaryButtonStyle())
                .accessibilityIdentifier("searchButton")
            }
            .padding(.leading, 13)
            .padding(.trailing, 8)
            .padding(.vertical, 7)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(AppTheme.surface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(searchFocused ? AppTheme.accentBorder : AppTheme.border, lineWidth: 1)
            )

            if let error = model.searchValidationError {
                Text(error)
                    .font(.system(size: 11.5))
                    .foregroundStyle(AppTheme.danger)
                    .padding(.leading, 4)
                    .accessibilityIdentifier("searchValidationError")
            }
        }
        .padding(.horizontal, 26)
        .padding(.bottom, 8)
        .onChange(of: model.searchText) { _, newValue in
            model.searchInputChanged(newValue)
        }
    }

    private var woggHintBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "cloud.fill")
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(AppTheme.info)
            Text("按片名搜索玩偶哥哥网页，并从详情页解析夸克网盘分享线路；未登录也可通过官方公共分享预览试播，扫码登录后可刷新授权播放地址。")
                .font(.system(size: 11.5))
                .foregroundStyle(AppTheme.textSecondary)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 26)
        .padding(.vertical, 8)
        .accessibilityIdentifier("woggHintBar")
    }

    @ViewBuilder
    private var woggListArea: some View {
        if model.activeSearchQuery == nil && model.listState == .idle {
            EmptyStateView(
                icon: "magnifyingglass",
                title: "搜索影片开始播放",
                message: "玩偶哥哥站点按影片名称搜索，并解析详情页中的夸克网盘分享。输入片名后按回车，例如“古乐风华录”。",
                accessibilityID: "woggSearchPrompt"
            )
        } else {
            loadedListArea
        }
    }

    private var categoriesBar: some View {
        Group {
            switch model.categoriesState {
            case .loading:
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small).tint(AppTheme.accent)
                    Text("正在加载分类…")
                        .font(.system(size: 12))
                        .foregroundStyle(AppTheme.textSecondary)
                }
                .padding(.horizontal, 26)
                .padding(.vertical, 9)
            case .loaded:
                if model.categories.isEmpty {
                    Text("接口未返回分类，显示全部内容")
                        .font(.system(size: 11.5))
                        .foregroundStyle(AppTheme.textTertiary)
                        .padding(.horizontal, 26)
                        .padding(.vertical, 8)
                } else {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(model.categories) { category in
                                CategoryChip(
                                    title: category.name,
                                    selected: model.selectedCategoryID == category.id && model.activeSearchQuery == nil,
                                    identifier: "category-\(category.id)"
                                ) {
                                    model.selectCategory(category.id)
                                }
                            }
                        }
                        .padding(.horizontal, 26)
                        .padding(.vertical, 8)
                    }
                }
            case .failed, .idle:
                EmptyView()
            }
        }
    }

    @ViewBuilder
    private var listArea: some View {
        switch model.categoriesState {
        case .failed(let message):
            ErrorStateView(
                title: "无法加载站点分类",
                message: message,
                retryTitle: "重试",
                onRetry: { model.retrySite() },
                accessibilityID: "categoriesError"
            )
        case .loading where model.listState == .idle:
            LoadingStateView(text: "正在加载分类…")
        case .loading:
            LoadingStateView(text: "正在加载分类…")
        case .idle:
            EmptyStateView(
                icon: "play.rectangle",
                title: "选择一个分类开始浏览",
                message: "正在准备站点内容。",
                accessibilityID: "listIdle"
            )
        case .loaded:
            loadedListArea
        }
    }

    @ViewBuilder
    private var loadedListArea: some View {
        switch model.listState {
        case .idle, .loading:
            LoadingStateView(text: "正在加载影片…")
                .accessibilityIdentifier("listLoading")
        case .failed(let message):
            ErrorStateView(
                title: "无法加载影片列表",
                message: message,
                retryTitle: "重试",
                onRetry: { model.retryCurrentList() },
                accessibilityID: "listError"
            )
        case .empty:
            if let query = model.activeSearchQuery {
                EmptyStateView(
                    icon: "magnifyingglass",
                    title: "没有找到相关影片",
                    message: "没有找到与“\(query)”匹配的影片，试试其他关键词，或清除搜索返回分类列表。",
                    actionTitle: "清除搜索",
                    action: { model.clearSearch() },
                    accessibilityID: "searchEmptyState"
                )
            } else {
                EmptyStateView(
                    icon: "film",
                    title: "暂无影片",
                    message: "该分类下暂无内容，可以换个分类，或点击刷新重试。",
                    actionTitle: "刷新",
                    action: { model.retryCurrentList() },
                    accessibilityID: "listEmptyState"
                )
            }
        case .loaded:
            videoGrid
        }
    }

    private var listHeading: String {
        if let query = model.activeSearchQuery {
            return "搜索“\(query)” · 本页 \(model.videos.count) 部"
        }
        return "\(model.selectedCategoryName) · 本页 \(model.videos.count) 部"
    }

    private var videoGrid: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .firstTextBaseline) {
                    Text(listHeading)
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                        .accessibilityIdentifier("listHeading")
                    Spacer()
                    Text("第 \(model.page) / \(model.pageCount) 页")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(AppTheme.textTertiary)
                }

                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: 168, maximum: 220), spacing: 18, alignment: .top)],
                    alignment: .leading,
                    spacing: 20
                ) {
                    ForEach(model.videos) { video in
                        VideoCardView(video: video) {
                            model.openDetail(video)
                        }
                    }
                }

                loadMoreFooter
            }
            .padding(.horizontal, 26)
            .padding(.top, 16)
            .padding(.bottom, 30)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityIdentifier("videoGrid")
    }

    @ViewBuilder
    private var loadMoreFooter: some View {
        if model.loadingMore {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small).tint(AppTheme.accent)
                Text("正在加载更多…")
                    .font(.system(size: 12))
                    .foregroundStyle(AppTheme.textSecondary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
        } else if let error = model.loadMoreError {
            VStack(spacing: 8) {
                Text("加载更多失败：\(error)")
                    .font(.system(size: 12))
                    .foregroundStyle(AppTheme.danger)
                    .multilineTextAlignment(.center)
                Button("重试加载更多") { model.loadMore() }
                    .buttonStyle(SecondaryButtonStyle())
                    .accessibilityIdentifier("loadMoreButton")
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
        } else if model.hasMorePages {
            Button("加载更多（第 \(model.page + 1) / \(model.pageCount) 页）") {
                model.loadMore()
            }
            .buttonStyle(SecondaryButtonStyle())
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
            .accessibilityIdentifier("loadMoreButton")
        }
    }
}

private struct CategoryChip: View {
    let title: String
    let selected: Bool
    let identifier: String
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        // Adapted from TVBox/FongMi TV category tab bars: text tabs with an
        // underline indicator instead of decorative pills.
        Button(action: action) {
            VStack(spacing: 6) {
                Text(title)
                    .font(.system(size: 13, weight: selected ? .semibold : .regular))
                    .foregroundStyle(selected ? AppTheme.accent : (hovering ? AppTheme.textPrimary : AppTheme.textSecondary))
                    .lineLimit(1)
                Rectangle()
                    .fill(selected ? AppTheme.accent : Color.clear)
                    .frame(height: 2)
            }
            .padding(.horizontal, 10)
            .padding(.top, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityIdentifier(identifier)
    }
}

struct UnsupportedSiteView: View {
    @EnvironmentObject private var model: AppModel
    let entry: SiteEntry
    let reason: SiteUnsupportedReason

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .top, spacing: 16) {
                    ZStack {
                        Circle()
                            .fill(AppTheme.warningSoft)
                            .frame(width: 62, height: 62)
                        Image(systemName: "nosign")
                            .font(.system(size: 25, weight: .semibold))
                            .foregroundStyle(AppTheme.warning)
                    }
                    VStack(alignment: .leading, spacing: 9) {
                        Text("此站点暂不支持")
                            .font(.system(size: 22, weight: .bold))
                            .foregroundStyle(AppTheme.textPrimary)
                            .accessibilityIdentifier("unsupportedTitle")
                        StatusBadge(
                            text: reason.code,
                            color: AppTheme.warning,
                            background: AppTheme.warningSoft,
                            icon: "exclamationmark.triangle.fill"
                        )
                        Text(reason.message)
                            .font(.system(size: 13.5))
                            .foregroundStyle(AppTheme.textSecondary)
                            .lineSpacing(4)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("unsupportedReason")
                    }
                }
                .padding(22)
                .frame(maxWidth: .infinity, alignment: .leading)
                .surfacePanel(cornerRadius: 16, border: AppTheme.warning.opacity(0.32))

                VStack(alignment: .leading, spacing: 10) {
                    Text("站点信息")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                    infoRow("名称", entry.site.name)
                    infoRow("Type", entry.site.type ?? "未声明")
                    infoRow("Key", entry.site.key.isEmpty ? "（空）" : entry.site.key)
                    infoRow("API", entry.site.api.isEmpty ? "（空）" : entry.site.api)
                    if let jar = entry.site.jar, !jar.isEmpty {
                        infoRow("Jar", jar)
                    }
                }
                .padding(18)
                .frame(maxWidth: .infinity, alignment: .leading)
                .surfacePanel()

                VStack(alignment: .leading, spacing: 8) {
                    Label("不会把无法执行的站点伪装成可用", systemImage: "shield.lefthalf.filled")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                    Text("当前原型只内置 HTTP 苹果 CMS JSON 接口（type=1）。csp_ 爬虫、JAR/DEX、Python spider、XML 接口和其他特殊解析器需要额外的运行时或解析器，因此这里明确标记为不支持，也不会向该站点发起加载请求。")
                        .font(.system(size: 12.5))
                        .foregroundStyle(AppTheme.textSecondary)
                        .lineSpacing(3.5)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(18)
                .frame(maxWidth: .infinity, alignment: .leading)
                .surfacePanel(fill: AppTheme.background.opacity(0.65))

                HStack {
                    Button {
                        model.showConfigManager()
                    } label: {
                        Label("打开配置管理", systemImage: "gearshape")
                    }
                    .buttonStyle(SecondaryButtonStyle())
                    .accessibilityIdentifier("unsupportedOpenConfigButton")
                    Spacer()
                }
            }
            .padding(.horizontal, 26)
            .padding(.vertical, 14)
            .frame(maxWidth: 860, alignment: .leading)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityIdentifier("unsupportedSiteView")
    }

    private func infoRow(_ label: String, _ value: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(label)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(AppTheme.textTertiary)
                .frame(width: 52, alignment: .leading)
            Text(value)
                .font(.system(size: 12, design: .monospaced))
                .foregroundStyle(AppTheme.textSecondary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
