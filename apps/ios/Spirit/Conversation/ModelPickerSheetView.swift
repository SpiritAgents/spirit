import SwiftUI

struct ModelPickerSheetView: View {
    @Bindable var store: ModelPickerStore
    var onSelectModel: (ModelOption) -> Void = { _ in }
    @Environment(\.dismiss) private var dismiss

    @State private var searchText = ""
    @State private var selectedDetent: PresentationDetent = .medium
    @FocusState private var isSearchFocused: Bool

    private var filteredGroups: [ModelProviderGroup] {
        store.filteredGroups(matching: searchText)
    }

    var body: some View {
        ScrollView(.vertical, showsIndicators: true) {
            LazyVStack(alignment: .leading, spacing: 18) {
                ForEach(filteredGroups) { group in
                    providerSection(group)
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 22)
            .padding(.bottom, 12)
        }
        .scrollDismissesKeyboard(.interactively)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay {
            if filteredGroups.isEmpty, !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                ContentUnavailableView.search(text: searchText)
            }
        }
        .safeAreaBar(edge: .bottom, spacing: 0) {
            searchBar
        }
        .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
        .presentationDetents([.medium, .large], selection: $selectedDetent)
        .presentationDragIndicator(.visible)
        .onChange(of: isSearchFocused) { _, focused in
            if focused, selectedDetent == .medium {
                selectedDetent = .large
            }
        }
    }

    // MARK: - Provider Groups & Model Rows

    @ViewBuilder
    private func providerSection(_ group: ModelProviderGroup) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(group.providerName)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                .accessibilityAddTraits(.isHeader)

            VStack(alignment: .leading, spacing: 2) {
                ForEach(group.models) { model in
                    modelRow(model)
                }
            }
        }
    }

    private func modelRow(_ model: ModelOption) -> some View {
        let isSelected = store.selectedModelID == model.id
        let rowShape = RoundedRectangle(cornerRadius: 12, style: .continuous)

        return Button {
            store.selectModel(model.id)
            onSelectModel(model)
            dismiss()
        } label: {
            HStack(spacing: 12) {
                Text(model.name)
                    .font(.body)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .truncationMode(.tail)

                Spacer(minLength: 0)

                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.primary)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                rowShape.fill(isSelected ? Color(.tertiarySystemFill) : Color.clear)
            }
            .contentShape(rowShape)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    // MARK: - Bottom Liquid Glass Search Bar

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(.secondary)

            TextField(
                "",
                text: $searchText,
                prompt: Text("model_picker.search_placeholder")
                    .foregroundStyle(.secondary)
            )
            .font(.body)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.search)
            .focused($isSearchFocused)

            if !searchText.isEmpty {
                Button {
                    searchText = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(.secondary)
                        .frame(width: 28, height: 28)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("common.cancel")
            }
        }
        .padding(.horizontal, 14)
        .frame(height: 44)
        .glassEffect(.regular.interactive(), in: .capsule)
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 8)
    }
}

#Preview("Light") {
    @Previewable @State var isPresented = true
    @Previewable @State var store = ModelPickerStore(
        groups: [
            ModelProviderGroup(
                id: "alpha",
                providerName: "Provider Alpha",
                models: [
                    ModelOption(id: "alpha::core-1", providerID: "alpha", modelName: "core-1", name: "Core 1", providerName: "Provider Alpha"),
                ]
            ),
        ],
        selectedModelID: "alpha::core-1"
    )
    Color(.systemBackground)
        .ignoresSafeArea()
        .sheet(isPresented: $isPresented) {
            ModelPickerSheetView(store: store)
        }
        .preferredColorScheme(.light)
}

#Preview("Dark") {
    @Previewable @State var isPresented = true
    @Previewable @State var store = ModelPickerStore(
        groups: [
            ModelProviderGroup(
                id: "alpha",
                providerName: "Provider Alpha",
                models: [
                    ModelOption(id: "alpha::core-1", providerID: "alpha", modelName: "core-1", name: "Core 1", providerName: "Provider Alpha"),
                ]
            ),
        ],
        selectedModelID: "alpha::core-1"
    )
    Color(.systemBackground)
        .ignoresSafeArea()
        .sheet(isPresented: $isPresented) {
            ModelPickerSheetView(store: store)
        }
        .preferredColorScheme(.dark)
}
