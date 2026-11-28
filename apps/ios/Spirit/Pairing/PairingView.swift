import SwiftUI

struct PairingView: View {
    var onPairWithQRCode: () -> Void = {}

    var body: some View {
        GeometryReader { proxy in
            VStack(spacing: 0) {
                Spacer(minLength: 24)

                SpiritGlassLogoView(width: 72, opticallyCentered: true)

                Spacer(minLength: 32)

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
                .frame(maxWidth: 420)
                .padding(.bottom, max(48, proxy.size.height * 0.09))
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
