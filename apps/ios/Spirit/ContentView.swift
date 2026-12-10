import SpiritCore
import SwiftUI

struct ContentView: View {
    @AppStorage(AppAppearance.storageKey) private var appearanceRawValue = AppAppearance.system.rawValue
    @Environment(\.scenePhase) private var scenePhase

    @State private var remoteController: RemoteHostController
    @State private var isShowingPairing: Bool
    @State private var allowPairingTransition: Bool
    @State private var isSettingsSheetPresented = false

    init() {
        let controller = RemoteHostController()
        _remoteController = State(initialValue: controller)
        _isShowingPairing = State(initialValue: !controller.deviceStore.hasPairedDevices)
        _allowPairingTransition = State(initialValue: controller.deviceStore.hasPairedDevices)
    }

    private var appearance: AppAppearance {
        AppAppearance(rawValue: appearanceRawValue) ?? .system
    }

    var body: some View {
        ConversationView(
            remoteController: remoteController,
            onSettingsPresented: {
                isSettingsSheetPresented = true
            },
            onSettingsDismissed: {
                isSettingsSheetPresented = false
                presentPairingIfUnpaired()
            }
        )
            .onAppear {
                appearance.applyToConnectedWindows()
                if remoteController.deviceStore.hasPairedDevices {
                    remoteController.connectActiveDeviceIfNeeded()
                }
            }
            .onChange(of: appearanceRawValue) { _, _ in
                appearance.applyToConnectedWindows()
            }
            .onChange(of: scenePhase) { _, newPhase in
                remoteController.handleScenePhaseChange(newPhase)
            }
            .onChange(of: remoteController.deviceStore.hasPairedDevices) { _, hasDevices in
                if !hasDevices, !isSettingsSheetPresented {
                    presentPairingIfUnpaired()
                }
            }
            .fullScreenCover(isPresented: $isShowingPairing) {
                PairingView(
                    controller: remoteController,
                    onCompletePairing: { _ in
                        allowPairingTransition = true
                        isShowingPairing = false
                    }
                )
            }
            .transaction { transaction in
                if !allowPairingTransition {
                    transaction.disablesAnimations = true
                }
            }
    }

    private func presentPairingIfUnpaired() {
        guard !remoteController.deviceStore.hasPairedDevices else { return }
        allowPairingTransition = true
        isShowingPairing = true
    }
}

#Preview {
    ContentView()
}
