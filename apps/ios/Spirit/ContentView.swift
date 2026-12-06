import SpiritCore
import SwiftUI

struct ContentView: View {
    @State private var isShowingPairing = true
    @State private var allowPairingTransition = false

    var body: some View {
        ConversationView()
            .fullScreenCover(isPresented: $isShowingPairing) {
                PairingView(
                    onSkip: {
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
