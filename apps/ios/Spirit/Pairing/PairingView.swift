import SwiftUI

private enum PairingRoute: Hashable {
    case instructions
    case scanner
    case manualEntry
    case handshake(SpiritPairingCode)
}

struct PairingView: View {
    let controller: RemoteHostController
    var onCompletePairing: (ManagedDevice) -> Void = { _ in }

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
                            },
                            onEnterLinkManually: {
                                navigationPath.append(.manualEntry)
                            }
                        )
                    case .scanner:
                        PairingScannerView(
                            onPairingSucceeded: { code in
                                navigationPath.append(.handshake(code))
                            }
                        )
                    case .manualEntry:
                        PairingManualEntryView(
                            onSubmitCode: { code in
                                navigationPath.append(.handshake(code))
                            }
                        )
                    case .handshake(let code):
                        PairingHandshakeView(
                            controller: controller,
                            code: code,
                            onPaired: onCompletePairing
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

struct PairingConnectSheetView: View {
    let controller: RemoteHostController
    var onCompletePairing: (ManagedDevice) -> Void = { _ in }

    @Environment(\.dismiss) private var dismiss
    @State private var navigationPath: [PairingRoute] = []

    var body: some View {
        NavigationStack(path: $navigationPath) {
            PairingInstructionsView(
                onScanPairingCode: {
                    navigationPath.append(.scanner)
                },
                onEnterLinkManually: {
                    navigationPath.append(.manualEntry)
                }
            )
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(role: .close) {
                        controller.cancelPairing()
                        dismiss()
                    }
                }
            }
            .navigationDestination(for: PairingRoute.self) { route in
                switch route {
                case .instructions:
                    EmptyView()
                case .scanner:
                    PairingScannerView(
                        onPairingSucceeded: { code in
                            navigationPath.append(.handshake(code))
                        }
                    )
                case .manualEntry:
                    PairingManualEntryView(
                        onSubmitCode: { code in
                            navigationPath.append(.handshake(code))
                        }
                    )
                case .handshake(let code):
                    PairingHandshakeView(
                        controller: controller,
                        code: code,
                        onPaired: { device in
                            onCompletePairing(device)
                            dismiss()
                        }
                    )
                }
            }
        }
    }
}

struct PairingManualEntryView: View {
    var onSubmitCode: (SpiritPairingCode) -> Void = { _ in }

    @State private var rawLink = ""
    @FocusState private var isFieldFocused: Bool

    private var parsedCode: SpiritPairingCode? {
        SpiritPairingCodeParser.parse(rawLink)
    }

    private var showsInvalidHint: Bool {
        !rawLink.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && parsedCode == nil
    }

    var body: some View {
        GeometryReader { proxy in
            VStack(spacing: 0) {
                Spacer(minLength: 24)

                VStack(spacing: 20) {
                    VStack(spacing: 14) {
                        Image(systemName: "link")
                            .font(.system(size: 48, weight: .light))
                            .foregroundStyle(.primary)
                            .accessibilityHidden(true)

                        Text("pairing.manual.title")
                            .font(.title.weight(.bold))
                            .foregroundStyle(.primary)
                            .multilineTextAlignment(.center)

                        Text("pairing.manual.subtitle")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        TextField(
                            "",
                            text: $rawLink,
                            prompt: Text("pairing.manual.placeholder")
                                .foregroundStyle(.secondary)
                        )
                        .font(.body.monospaced())
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .submitLabel(.go)
                        .focused($isFieldFocused)
                        .onSubmit {
                            submitIfValid()
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 14)
                        .background(
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .fill(Color(.secondarySystemBackground))
                        )

                        if showsInvalidHint {
                            Text("pairing.scanner.invalid_code")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 4)
                                .transition(.opacity)
                        }
                    }
                    .animation(.easeInOut(duration: 0.18), value: showsInvalidHint)
                }
                .frame(maxWidth: 420)

                Spacer(minLength: 32)

                Button {
                    submitIfValid()
                } label: {
                    Text("pairing.manual.connect")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.primaryForeground)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .disabled(parsedCode == nil)
                .frame(maxWidth: 420)
                .padding(.bottom, max(20, proxy.size.height * 0.04))
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color(.systemBackground).ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            isFieldFocused = true
        }
    }

    private func submitIfValid() {
        guard let parsedCode else { return }
        isFieldFocused = false
        onSubmitCode(parsedCode)
    }
}

struct PairingHandshakeView: View {
    let controller: RemoteHostController
    let code: SpiritPairingCode
    var onPaired: (ManagedDevice) -> Void = { _ in }

    @State private var attemptID = UUID()

    private var hostDisplayLabel: String {
        code.origin.host ?? code.origin.absoluteString
    }

    var body: some View {
        GeometryReader { proxy in
            VStack(spacing: 0) {
                Spacer(minLength: 24)

                VStack(spacing: 18) {
                    statusIcon

                    VStack(spacing: 8) {
                        statusTitle
                            .font(.title2.weight(.bold))
                            .foregroundStyle(.primary)
                            .multilineTextAlignment(.center)

                        statusSubtitle
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                }
                .frame(maxWidth: 420)

                Spacer(minLength: 32)

                if case .failed = controller.pairingState {
                    Button {
                        attemptID = UUID()
                    } label: {
                        Text("pairing.retry")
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
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color(.systemBackground).ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .task(id: attemptID) {
            if let device = await controller.startPairing(with: code) {
                onPaired(device)
            }
        }
        .onDisappear {
            controller.cancelPairing()
        }
    }

    @ViewBuilder
    private var statusIcon: some View {
        switch controller.pairingState {
        case .failed:
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 48, weight: .light))
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
        case .idle, .connecting, .waitingApproval:
            VStack(spacing: 16) {
                Image(systemName: "laptopcomputer")
                    .font(.system(size: 52, weight: .light))
                    .foregroundStyle(.primary)
                    .accessibilityHidden(true)

                ProgressView()
                    .controlSize(.regular)
            }
        }
    }

    @ViewBuilder
    private var statusTitle: some View {
        switch controller.pairingState {
        case .waitingApproval:
            Text("pairing.status.waiting_approval")
        case .failed:
            Text("pairing.status.failed")
        case .idle, .connecting:
            Text("pairing.status.connecting")
        }
    }

    @ViewBuilder
    private var statusSubtitle: some View {
        switch controller.pairingState {
        case .waitingApproval:
            Text("pairing.status.waiting_approval_hint")
        case .failed(let message):
            Text(message)
        case .idle, .connecting:
            Text(hostDisplayLabel)
        }
    }
}

#Preview("Light") {
    PairingView(
        controller: RemoteHostController(
            deviceStore: DeviceStore(devices: [], credentialStore: InMemoryDeviceCredentialStore())
        )
    )
    .preferredColorScheme(.light)
}

#Preview("Dark") {
    PairingView(
        controller: RemoteHostController(
            deviceStore: DeviceStore(devices: [], credentialStore: InMemoryDeviceCredentialStore())
        )
    )
    .preferredColorScheme(.dark)
}
