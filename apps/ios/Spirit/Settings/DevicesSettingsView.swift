import SwiftUI

struct DevicesSettingsView: View {
    let store: DeviceStore

    @State private var isShowingConnectSheet = false

    var body: some View {
        List {
            Section("settings.devices.title") {
                ForEach(store.devices) { device in
                    let isSelected = store.selectedDevice?.id == device.id
                    Button {
                        store.selectDevice(device.id)
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: device.kind.systemImage)
                                .font(.system(size: 18, weight: .regular))
                                .foregroundStyle(.secondary)
                                .frame(width: 28, alignment: .center)
                                .accessibilityHidden(true)

                            VStack(alignment: .leading, spacing: 2) {
                                Text(device.name)
                                    .font(.body)
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)

                                Text(String(localized: device.status.titleKey))
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }

                            Spacer(minLength: 0)

                            if isSelected {
                                Image(systemName: "checkmark")
                                    .font(.body.weight(.semibold))
                                    .foregroundStyle(Color.accentColor)
                            }
                        }
                        .padding(.vertical, 2)
                        .contentShape(Rectangle())
                    }
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }

                Button("settings.devices.connect") {
                    isShowingConnectSheet = true
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
        .navigationTitle("settings.devices.title")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $isShowingConnectSheet) {
            PairingConnectSheetView(
                onCompletePairing: { code in
                    store.addDevice(from: code)
                }
            )
        }
    }
}

#Preview("Light") {
    NavigationStack {
        DevicesSettingsView(store: DeviceStore.previewSample())
    }
    .preferredColorScheme(.light)
}

#Preview("Dark") {
    NavigationStack {
        DevicesSettingsView(store: DeviceStore.previewSample())
    }
    .preferredColorScheme(.dark)
}
