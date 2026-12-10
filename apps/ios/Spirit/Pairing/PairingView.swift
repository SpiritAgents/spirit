import SwiftUI

private enum PairingRoute: Hashable {
    case instructions
    case scanner
}

struct PairingView: View {
    var onCompletePairing: (SpiritPairingCode) -> Void = { _ in }

    @State private var navigationPath: [PairingRoute] = []

    var body: some View {
        NavigationStack(path: $navigationPath) {
            welcomeContent
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(for: PairingRoute.self) { route in
                    switch route {
                    case .instructions:
                        PairingInstructionsView(
                            onScanPairingCode: {
                                navigationPath.append(.scanner)
                            }
                        )
                    case .scanner:
                        PairingScannerView(
                            onPairingSucceeded: onCompletePairing
                        )
                    }
                }
        }
    }

    private var welcomeContent: some View {
        GeometryReader { proxy in
            VStack(spacing: 0) {
                Spacer(minLength: 24)

                SpiritGlassLogoView(width: 72, opticallyCentered: true)

                Spacer(minLength: 32)

                Button {
                    navigationPath.append(.instructions)
                } label: {
                    Text("pairing.continue")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.primaryForeground)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .frame(maxWidth: 420)
                .padding(.bottom, max(20, proxy.size.height * 0.04))
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color(.systemBackground).ignoresSafeArea())
    }
}

#Preview("Light") {
    PairingView()
        .preferredColorScheme(.light)
}

#Preview("Dark") {
    PairingView()
        .preferredColorScheme(.dark)
}

struct PairingConnectSheetView: View {
    var onCompletePairing: (SpiritPairingCode) -> Void = { _ in }

    @Environment(\.dismiss) private var dismiss
    @State private var isShowingScanner = false

    var body: some View {
        NavigationStack {
            PairingInstructionsView(
                onScanPairingCode: {
                    isShowingScanner = true
                }
            )
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(role: .close) {
                        dismiss()
                    }
                }
            }
            .navigationDestination(isPresented: $isShowingScanner) {
                PairingScannerView(
                    onPairingSucceeded: { code in
                        onCompletePairing(code)
                        dismiss()
                    }
                )
            }
        }
    }
}
