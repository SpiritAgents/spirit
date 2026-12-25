import SwiftUI
import UIKit

struct SettingsView: View {
    private struct DemoSection: Identifiable {
        let id: String
        let items: [DemoItem]
    }

    private struct DemoItem: Identifiable {
        let id: String
        let titleKey: String.LocalizationValue
        let systemImage: String

        var localizedTitle: String {
            String(localized: titleKey)
        }
    }

    @Environment(\.dismiss) private var dismiss
    let remoteController: RemoteHostController
    @State private var searchText = ""

    private var deviceStore: DeviceStore {
        remoteController.deviceStore
    }

    private let sections: [DemoSection] = [
        DemoSection(
            id: "preferences",
            items: [
                DemoItem(id: "general", titleKey: "settings.general", systemImage: "gearshape"),
                DemoItem(id: "appearance", titleKey: "settings.appearance", systemImage: "circle.lefthalf.filled"),
                DemoItem(id: "notifications", titleKey: "settings.notifications", systemImage: "bell"),
            ]
        ),
        DemoSection(
            id: "capabilities",
            items: [
                DemoItem(id: "models", titleKey: "settings.models", systemImage: "cpu"),
                DemoItem(id: "agents", titleKey: "settings.agents", systemImage: "sparkles"),
                DemoItem(id: "skills", titleKey: "settings.skills", systemImage: "wand.and.stars"),
                DemoItem(id: "rules", titleKey: "settings.rules", systemImage: "doc.text"),
                DemoItem(id: "mcps", titleKey: "settings.mcps", systemImage: "puzzlepiece.extension"),
                DemoItem(id: "hooks", titleKey: "settings.hooks", systemImage: "bolt"),
            ]
        ),
        DemoSection(
            id: "advanced",
            items: [
                DemoItem(id: "developer", titleKey: "settings.developer", systemImage: "hammer"),
            ]
        ),
    ]

    private var isSearching: Bool {
        !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private static let englishBundle = Bundle.main.path(forResource: "en", ofType: "lproj")
        .flatMap(Bundle.init(path:)) ?? .main

    private var filteredSections: [DemoSection] {
        let query = SearchQuery(searchText)
        guard !query.isEmpty else { return sections }

        return sections.compactMap { section in
            let matches = section.items.filter { item in
                var keys = [item.titleKey]
                if item.id == "general" {
                    keys += ["settings.general.language", "settings.general.composer_predictions"]
                }
                return query.matches(keys.flatMap {
                    [String(localized: $0), String(localized: $0, bundle: Self.englishBundle)]
                })
            }
            guard !matches.isEmpty else { return nil }
            return DemoSection(id: section.id, items: matches)
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if !isSearching, let selectedDevice = deviceStore.selectedDevice {
                    Section {
                        NavigationLink {
                            DevicesSettingsView(controller: remoteController)
                        } label: {
                            SettingsDeviceCardRow(device: selectedDevice)
                        }
                    }
                }

                ForEach(filteredSections) { section in
                    Section {
                        ForEach(section.items) { item in
                            NavigationLink {
                                destinationView(for: item)
                            } label: {
                                Label {
                                    Text(item.localizedTitle)
                                        .foregroundStyle(.primary)
                                } icon: {
                                    Image(systemName: item.systemImage)
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
            .overlay {
                if filteredSections.isEmpty {
                    ContentUnavailableView.search(text: searchText)
                }
            }
            .navigationTitle("settings.title")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $searchText, prompt: "common.search")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(role: .close) {
                        dismiss()
                    }
                }

                DefaultToolbarItem(kind: .search, placement: .bottomBar)
            }
            .onChange(of: remoteController.deviceStore.hasPairedDevices) { _, hasDevices in
                if !hasDevices {
                    dismiss()
                }
            }
        }
    }

    @ViewBuilder
    private func destinationView(for item: DemoItem) -> some View {
        switch item.id {
        case "general":
            GeneralSettingsView(controller: remoteController)
        case "appearance":
            AppearanceSettingsView()
        default:
            Color(.systemGroupedBackground)
                .ignoresSafeArea()
                .navigationTitle(item.localizedTitle)
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}

private struct SettingsDeviceCardRow: View {
    let device: ManagedDevice

    var body: some View {
        HStack(spacing: 14) {
            ZStack {
                Circle()
                    .fill(Color(.tertiarySystemFill))
                Image(systemName: device.kind.systemImage)
                    .font(.system(size: 23, weight: .medium))
                    .foregroundStyle(.primary)
            }
            .frame(width: 56, height: 56)
            .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                Text(device.name)
                    .font(.title3.weight(.medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)

                Text(String(localized: device.status.titleKey))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Spacer(minLength: 0)
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
    }
}

struct AppearanceSettingsView: View {
    @AppStorage(AppAppearance.storageKey) private var appearanceRawValue = AppAppearance.system.rawValue

    var body: some View {
        List {
            Section {
                Picker("settings.appearance", selection: $appearanceRawValue) {
                    ForEach(AppAppearance.allCases) { option in
                        Text(String(localized: option.titleKey))
                            .foregroundStyle(.primary)
                            .tag(option.rawValue)
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
                .tint(.primary)
            }
        }
        .listStyle(.insetGrouped)
        .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
        .navigationTitle("settings.appearance")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct GeneralSettingsView: View {
    let controller: RemoteHostController
    @State private var pendingPredictionSetting: Bool?
    @State private var saveFailed = false
    @Environment(\.openURL) private var openURL

    private var currentLanguageName: String {
        let preferred = Bundle.main.preferredLocalizations.first ?? Locale.current.identifier
        return Locale.current.localizedString(forIdentifier: preferred) ?? preferred
    }

    var body: some View {
        List {
            Section {
                Button {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        openURL(url)
                    }
                } label: {
                    HStack(spacing: 8) {
                        Text("settings.general.language")
                            .foregroundStyle(.primary)

                        Spacer(minLength: 0)

                        Text(currentLanguageName)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)

                        Image(systemName: "chevron.right")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .contentShape(Rectangle())
                }
            }

            if let enabled = controller.latestSnapshot?.config.composerPredictions {
                Section {
                    Toggle("settings.general.composer_predictions", isOn: Binding(
                        get: { pendingPredictionSetting ?? enabled },
                        set: { value in
                            pendingPredictionSetting = value
                            Task {
                                defer { pendingPredictionSetting = nil }
                                do {
                                    try await controller.setComposerPredictions(value)
                                } catch {
                                    saveFailed = true
                                }
                            }
                        }
                    ))
                    .disabled(pendingPredictionSetting != nil)
                } header: {
                    Text("settings.general.composer")
                } footer: {
                    Text("settings.general.composer_predictions_description")
                }
            }
        }
        .alert("settings.general.save_failed", isPresented: $saveFailed) {}
        .listStyle(.insetGrouped)
        .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
        .navigationTitle("settings.general")
        .navigationBarTitleDisplayMode(.inline)
    }
}

#Preview("Light") {
    SettingsView(
        remoteController: RemoteHostController(
            deviceStore: DeviceStore(
                devices: [ManagedDevice(name: "Host Alpha", kind: .laptop, status: .online)],
                credentialStore: InMemoryDeviceCredentialStore()
            )
        )
    )
    .preferredColorScheme(.light)
}

#Preview("Dark") {
    SettingsView(
        remoteController: RemoteHostController(
            deviceStore: DeviceStore(
                devices: [ManagedDevice(name: "Host Alpha", kind: .laptop, status: .online)],
                credentialStore: InMemoryDeviceCredentialStore()
            )
        )
    )
    .preferredColorScheme(.dark)
}
