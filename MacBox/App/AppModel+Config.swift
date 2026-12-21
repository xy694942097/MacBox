import Foundation

@MainActor
extension AppModel {
    // MARK: - Sheet / importer presentation

    func openAddRemoteSheet() {
        addConfigError = nil
        isAddingRemoteConfig = false
        isAddRemoteSheetPresented = true
    }

    func closeAddRemoteSheet() {
        guard !isAddingRemoteConfig else { return }
        isAddRemoteSheetPresented = false
        addConfigError = nil
    }

    func openLocalImporter() {
        isLocalImporterPresented = true
    }

    // MARK: - Add remote config

    @discardableResult
    func addRemoteConfig(urlString: String) async -> Bool {
        guard !isAddingRemoteConfig else { return false }
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = url.host,
              !host.isEmpty else {
            addConfigError = "请输入有效的 HTTP(S) 配置地址，例如 https://example.com/tvbox.json"
            return false
        }

        let normalizedURL = url.absoluteString
        if state.configurations.contains(where: { config in
            guard config.parentID == nil else { return false }
            if case .remote(let existing) = config.origin {
                return existing == normalizedURL
            }
            return false
        }) {
            addConfigError = "该远程配置已存在，可在配置列表中刷新它。"
            return false
        }

        isAddingRemoteConfig = true
        addConfigError = nil
        defer { isAddingRemoteConfig = false }

        do {
            let result = try await fetchConfigDocument(from: url)
            let summary = await installRootDocument(
                rawContent: result.rawContent,
                document: result.document,
                origin: .remote(url: normalizedURL),
                baseURL: url,
                allowFileURLs: false,
                fallbackName: host
            )
            setNotice(
                Self.noticeText(prefix: "已添加配置「\(summary.name)」", summary: summary),
                tone: summary.supportedSites == 0 ? .warning : .success
            )
            reconcileSelectionAfterConfigChange(activate: section == .browse)
            return true
        } catch {
            addConfigError = Self.friendlyError(error, prefix: "无法添加远程配置")
            return false
        }
    }

    // MARK: - Import local JSON

    @discardableResult
    func importLocalConfig(from url: URL) async -> Bool {
        guard !isImportingLocalConfig else { return false }
        isImportingLocalConfig = true
        defer { isImportingLocalConfig = false }

        let didAccess = url.startAccessingSecurityScopedResource()
        defer {
            if didAccess { url.stopAccessingSecurityScopedResource() }
        }

        do {
            let data = try Data(contentsOf: url)
            guard !data.isEmpty else { throw TVBoxConfigError.emptyContent }
            let cleaned = try TVBoxConfigParser.decodeText(from: data)
            let document = try MultiRepoConfigParser.parse(jsonString: cleaned, baseURL: url)
            let fileName = url.lastPathComponent.isEmpty ? "config.json" : url.lastPathComponent
            let summary = await installRootDocument(
                rawContent: cleaned,
                document: document,
                origin: .local(fileName: fileName),
                baseURL: url,
                allowFileURLs: true,
                fallbackName: fileName
            )
            setNotice(
                Self.noticeText(prefix: "已导入本地配置「\(summary.name)」", summary: summary),
                tone: summary.supportedSites == 0 ? .warning : .success
            )
            reconcileSelectionAfterConfigChange(activate: section == .browse)
            return true
        } catch {
            alertMessage = Self.friendlyError(error, prefix: "导入本地配置失败")
            return false
        }
    }

    // MARK: - Toggle / delete / refresh

    func setConfigEnabled(id: UUID, enabled: Bool) {
        guard let index = state.configurations.firstIndex(where: { $0.id == id }) else { return }
        guard state.configurations[index].enabled != enabled else { return }
        state.configurations[index].enabled = enabled
        persistState()
        reconcileSelectionAfterConfigChange(activate: section == .browse)
    }

    func deleteConfig(id: UUID) {
        guard let config = config(withID: id) else { return }
        let removalIDs = Set([id] + descendantConfigurations(of: id).map(\.id))
        let removed = state.configurations.filter { removalIDs.contains($0.id) }
        state.configurations.removeAll { removalIDs.contains($0.id) }
        if let selection = state.selection, removalIDs.contains(selection.configurationID) {
            state.selection = nil
        }
        state.categoryBySite = state.categoryBySite.filter { key, _ in
            !removalIDs.contains(where: { key.hasPrefix($0.uuidString + "|") })
        }
        rebuildConfigIndex()
        persistState()
        setNotice("已删除配置「\(config.name)」\(removed.count > 1 ? "及其 \(removed.count - 1) 个子仓" : "")")
        reconcileSelectionAfterConfigChange(activate: section == .browse)
    }

    func refreshConfig(id: UUID) async {
        await refreshConfigWithRepositorySupport(id: id)
    }
}
