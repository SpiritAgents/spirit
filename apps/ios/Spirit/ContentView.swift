import SpiritCore
import SwiftUI

struct ContentView: View {
    @AppStorage(AppAppearance.storageKey) private var appearanceRawValue = AppAppearance.system.rawValue

    #if DEBUG
    @State private var isShowingPairing = !ProcessInfo.processInfo.arguments.contains("--skip-pairing")
    #else
    @State private var isShowingPairing = true
    #endif
    @State private var allowPairingTransition = false

    private var appearance: AppAppearance {
        AppAppearance(rawValue: appearanceRawValue) ?? .system
    }

    var body: some View {
        ConversationView()
            .onAppear {
                appearance.applyToConnectedWindows()
            }
            .onChange(of: appearanceRawValue) { _, _ in
                appearance.applyToConnectedWindows()
            }
            .fullScreenCover(isPresented: $isShowingPairing) {
                PairingView(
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
}

#Preview {
    ContentView()
}
