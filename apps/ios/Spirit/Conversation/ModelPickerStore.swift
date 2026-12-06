import Foundation
import Observation

struct ModelOption: Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let providerName: String
}

struct ModelProviderGroup: Identifiable, Hashable, Sendable {
    let id: String
    let providerName: String
    let models: [ModelOption]
}

@Observable
@MainActor
final class ModelPickerStore {
    let groups: [ModelProviderGroup]
    private(set) var selectedModelID: ModelOption.ID

    init(groups: [ModelProviderGroup], selectedModelID: ModelOption.ID) {
        self.groups = groups
        self.selectedModelID = selectedModelID
    }

    var selectedModel: ModelOption? {
        for group in groups {
            if let match = group.models.first(where: { $0.id == selectedModelID }) {
                return match
            }
        }
        return groups.first?.models.first
    }

    var selectedModelName: String {
        selectedModel?.name ?? ""
    }

    func selectModel(_ id: ModelOption.ID) {
        selectedModelID = id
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

    static func previewSample() -> ModelPickerStore {
        let groups: [ModelProviderGroup] = [
            ModelProviderGroup(
                id: "anthropic",
                providerName: "Anthropic",
                models: [
                    ModelOption(
                        id: "anthropic/claude-fable-5.2",
                        name: "Claude Fable 5.2",
                        providerName: "Anthropic"
                    ),
                    ModelOption(
                        id: "anthropic/claude-opus-5.5",
                        name: "Claude Opus 5.5",
                        providerName: "Anthropic"
                    ),
                ]
            ),
            ModelProviderGroup(
                id: "google",
                providerName: "Google",
                models: [
                    ModelOption(
                        id: "google/gemini-4-neon",
                        name: "Gemini 4 Neon",
                        providerName: "Google"
                    ),
                ]
            ),
            ModelProviderGroup(
                id: "openai",
                providerName: "OpenAI",
                models: [
                    ModelOption(
                        id: "openai/gpt-6.2-astra",
                        name: "GPT-6.2 Astra",
                        providerName: "OpenAI"
                    ),
                ]
            ),
        ]

        return ModelPickerStore(
            groups: groups,
            selectedModelID: "google/gemini-4-neon"
        )
    }
}
