import SwiftUI

struct DevicesSettingsView: View {
    let controller: RemoteHostController

    @State private var isShowingConnectSheet = false

    private var store: DeviceStore {
        controller.deviceStore
    }

    var body: some View {
        List {
            Section("settings.devices.title") {
                ForEach(store.devices) { device in
                    let isSelected = store.selectedDevice?.id == device.id
                    Button {
                        controller.selectDevice(device.id)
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
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button(role: .destructive) {
                            controller.removeDevice(device.id)
                        } label: {
                            Label("common.delete", systemImage: "trash")
                        }
                    }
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
        .task {
            await controller.probeAllDevicesHealth()
        }
        .sheet(isPresented: $isShowingConnectSheet) {
            PairingConnectSheetView(controller: controller)
        }
    }
}

#Preview("Light") {
    NavigationStack {
        DevicesSettingsView(
            controller: RemoteHostController(
                deviceStore: DeviceStore(
                    devices: [
                        ManagedDevice(name: "Host Alpha", kind: .laptop, status: .online),
                        ManagedDevice(name: "Host Beta", kind: .desktop, status: .offline),
                    ],
                    credentialStore: InMemoryDeviceCredentialStore()
                )
            )
        )
    }
    .preferredColorScheme(.light)
}

#Preview("Dark") {
    NavigationStack {
        DevicesSettingsView(
            controller: RemoteHostController(
                deviceStore: DeviceStore(
                    devices: [
                        ManagedDevice(name: "Host Alpha", kind: .laptop, status: .online),
                        ManagedDevice(name: "Host Beta", kind: .desktop, status: .offline),
                    ],
                    credentialStore: InMemoryDeviceCredentialStore()
                )
            )
        )
    }
    .preferredColorScheme(.dark)
}
