import SwiftUI

struct PairingView: View {
    var onPairWithQRCode: () -> Void = {}
    var onSkip: () -> Void = {}

    var body: some View {
        GeometryReader { proxy in
            VStack(spacing: 0) {
                Spacer(minLength: 24)

                SpiritGlassLogoView(width: 72, opticallyCentered: true)

                Spacer(minLength: 32)

                VStack(spacing: 8) {
                    Button(action: onPairWithQRCode) {
                        Label("pairing.scan_pairing_code", systemImage: "qrcode.viewfinder")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.primaryForeground)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .controlSize(.large)

                    Button(action: onSkip) {
                        Text("pairing.skip")
                            .font(.body.weight(.medium))
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                }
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
