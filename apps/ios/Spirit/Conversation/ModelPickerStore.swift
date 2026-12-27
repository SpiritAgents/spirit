import Foundation
import Observation

struct ModelOption: Identifiable, Hashable, Sendable {
    let id: String
    let providerID: String
    let modelName: String
    let name: String
    let providerName: String

    init(
        id: String,
        providerID: String = "",
        modelName: String? = nil,
        name: String,
        providerName: String
    ) {
        self.id = id
        self.providerID = providerID
        self.modelName = modelName ?? name
        self.name = name
        self.providerName = providerName
    }
}

struct ModelProviderGroup: Identifiable, Hashable, Sendable {
    let id: String
    let providerName: String
    let models: [ModelOption]
}

@Observable
@MainActor
final class ModelPickerStore {
    private(set) var groups: [ModelProviderGroup]
    private(set) var selectedModelID: ModelOption.ID
    private(set) var fallbackActiveModelName: String = ""

    init(groups: [ModelProviderGroup] = [], selectedModelID: ModelOption.ID = "") {
        self.groups = groups
        self.selectedModelID = selectedModelID
    }

    private var exactSelectedModel: ModelOption? {
        guard !selectedModelID.isEmpty else { return nil }
        for group in groups {
            if let match = group.models.first(where: { $0.id == selectedModelID }) {
                return match
            }
        }
        return nil
    }

    var selectedModel: ModelOption? {
        exactSelectedModel ?? groups.first?.models.first
    }

    var selectedModelName: String {
        if let exact = exactSelectedModel {
            return exact.name
        }
        if !fallbackActiveModelName.isEmpty {
            return fallbackActiveModelName
        }
        return groups.first?.models.first?.name ?? ""
    }

    func selectModel(_ id: ModelOption.ID) {
        selectedModelID = id
    }

    func applyCatalog(
        groups: [ModelProviderGroup],
        activeModelID: String? = nil,
        fallbackName: String? = nil
    ) {
        self.groups = groups
        if let activeModelID, !activeModelID.isEmpty {
            self.selectedModelID = activeModelID
        }
        if let fallbackName, !fallbackName.isEmpty {
            self.fallbackActiveModelName = fallbackName
        }
    }

    func applyActiveModel(id: String, fallbackName: String) {
        if !id.isEmpty {
            selectedModelID = id
        }
        if !fallbackName.isEmpty {
            fallbackActiveModelName = fallbackName
        }
    }

    func clear() {
        groups = []
        selectedModelID = ""
        fallbackActiveModelName = ""
    }

    func filteredGroups(matching rawQuery: String) -> [ModelProviderGroup] {
        let query = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return groups }

        return groups.compactMap { group in
            let providerMatches = group.providerName.localizedStandardContains(query)
            let models = providerMatches
                ? group.models
                : group.models.filter { $0.name.localizedStandardContains(query) }
            guard !models.isEmpty else { return nil }
            return ModelProviderGroup(
                id: group.id,
                providerName: group.providerName,
                models: models
            )
        }
    }
}
