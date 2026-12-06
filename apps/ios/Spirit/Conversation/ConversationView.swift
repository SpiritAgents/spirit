import SwiftUI
import UIKit

struct ConversationView: View {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    @State private var threadStore = ThreadListStore.previewSample()
    @State private var isSidebarOpen = false
    @State private var isShowingSettings = false
    @State private var composerText = ""

    var body: some View {
        SidebarDrawerContainer(isOpen: $isSidebarOpen) {
            SidebarView(
                store: threadStore,
                onSelectThread: { _ in
                    if horizontalSizeClass == .compact {
                        withAnimation(.spring(response: 0.34, dampingFraction: 0.88, blendDuration: 0)) {
                            isSidebarOpen = false
                        }
                    }
                },
                onNewThread: {
                    threadStore.selectedThreadID = nil
                    if horizontalSizeClass == .compact {
                        withAnimation(.spring(response: 0.34, dampingFraction: 0.88, blendDuration: 0)) {
                            isSidebarOpen = false
                        }
                    }
                },
                onOpenSettings: {
                    isShowingSettings = true
                }
            )
        } content: {
            ScrollView(.vertical, showsIndicators: true) {
                Color.clear
                    .frame(maxWidth: .infinity)
                    .frame(height: 1)
            }
            .scrollDismissesKeyboard(.interactively)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
            .onTapGesture {
                dismissKeyboard()
            }
            .background(Color(.systemBackground).ignoresSafeArea())
            .safeAreaBar(edge: .top, spacing: 0) {
                HStack {
                    Button {
                        withAnimation(.spring(response: 0.34, dampingFraction: 0.88, blendDuration: 0)) {
                            isSidebarOpen.toggle()
                        }
                    } label: {
                        Image(systemName: "sidebar.leading")
                            .font(.system(size: 17, weight: .medium))
                            .foregroundStyle(.primary)
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: .circle)
                    .accessibilityLabel("conversation.toggle_sidebar")

                    Spacer()
                }
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 8)
            }
            .safeAreaBar(edge: .bottom, spacing: 0) {
                ConversationComposerView(
                    text: $composerText,
                    onSend: {
                        composerText = ""
                    }
                )
            }
            .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
        }
        .sheet(isPresented: $isShowingSettings) {
            SettingsView()
        }
    }

    private func dismissKeyboard() {
        UIApplication.shared.sendAction(
            #selector(UIResponder.resignFirstResponder),
            to: nil,
            from: nil,
            for: nil
        )
    }
}

#Preview("Light") {
    ConversationView()
        .preferredColorScheme(.light)
}

#Preview("Dark") {
    ConversationView()
        .preferredColorScheme(.dark)
}
