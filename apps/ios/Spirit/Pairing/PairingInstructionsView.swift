import SwiftUI

enum PairingHostClient: String, CaseIterable, Identifiable {
    case desktop
    case cli

    var id: String { rawValue }
}

struct PairingInstructionsView: View {
    var onScanPairingCode: () -> Void = {}
    var onEnterLinkManually: () -> Void = {}

    @State private var selectedClient: PairingHostClient = .desktop

    var body: some View {
        GeometryReader { proxy in
            VStack(spacing: 0) {
                Spacer(minLength: 24)

                VStack(spacing: 24) {
                    VStack(spacing: 14) {
                        Image(systemName: "laptopcomputer")
                            .font(.system(size: 52, weight: .light))
                            .foregroundStyle(.primary)
                            .accessibilityHidden(true)

                        Text("pairing.instructions.title")
                            .font(.title.weight(.bold))
                            .foregroundStyle(.primary)
                            .multilineTextAlignment(.center)
                    }

                    VStack(spacing: 16) {
                        Picker(
                            "pairing.instructions.client_picker",
                            selection: $selectedClient.animation(.snappy(duration: 0.25))
                        ) {
                            Text("pairing.instructions.client_desktop")
                                .tag(PairingHostClient.desktop)
                            Text("pairing.instructions.client_cli")
                                .tag(PairingHostClient.cli)
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()

                        instructionCard
                            .frame(maxWidth: .infinity, minHeight: 112)
                    }
                }
                .frame(maxWidth: 420)

                Spacer(minLength: 32)

                VStack(spacing: 12) {
                    Button(action: onScanPairingCode) {
                        Text("pairing.scan_pairing_code")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.primaryForeground)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .controlSize(.large)

                    Button(action: onEnterLinkManually) {
                        Text("pairing.enter_link_manually")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                    .buttonStyle(.plain)
                }
                .frame(maxWidth: 420)
                .padding(.bottom, max(20, proxy.size.height * 0.04))
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color(.systemBackground).ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
    }

    private var instructionCard: some View {
        ZStack {
            if selectedClient == .desktop {
                VStack(spacing: 12) {
                    Text("pairing.instructions.desktop_intro")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)

                    HStack(spacing: 6) {
                        breadcrumbPill("settings.title")
                        breadcrumbChevron
                        breadcrumbPill("pairing.instructions.desktop_remote_control")
                        breadcrumbChevron
                        breadcrumbPill("pairing.instructions.desktop_pair")
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                .transition(.opacity)
            } else {
                VStack(spacing: 12) {
                    Text("pairing.instructions.cli_intro")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)

                    Text("spirit remote pair")
                        .font(.subheadline.monospaced().weight(.medium))
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(Color(.tertiarySystemFill))
                        )
                }
                .transition(.opacity)
            }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 18)
        .frame(maxWidth: .infinity)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(Color(.secondarySystemBackground))
        )
    }

    private func breadcrumbPill(_ key: LocalizedStringKey) -> some View {
        Text(key)
            .font(.footnote.weight(.medium))
            .foregroundStyle(.primary)
            .lineLimit(1)
            .minimumScaleFactor(0.82)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color(.tertiarySystemFill))
            )
    }

    private var breadcrumbChevron: some View {
        Image(systemName: "chevron.right")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.tertiary)
            .accessibilityHidden(true)
    }
}

#Preview("Light") {
    NavigationStack {
        PairingInstructionsView()
    }
    .preferredColorScheme(.light)
}

#Preview("Dark") {
    NavigationStack {
        PairingInstructionsView()
    }
    .preferredColorScheme(.dark)
}
