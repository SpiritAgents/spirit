import SwiftUI
import UIKit

struct ConversationView: View {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    @State private var threadStore = ThreadListStore.previewSample()
    @State private var conversationStore = ConversationStore.previewSample()
    @State private var isSidebarOpen = false
    @State private var isShowingSettings = false
    @State private var composerText = ""

    private var currentItems: [ConversationItem] {
        conversationStore.items(for: threadStore.selectedThreadID)
    }

    private var isCurrentThreadStreaming: Bool {
        conversationStore.isStreaming(for: threadStore.selectedThreadID)
    }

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
                    conversationStore.clearDraft()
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
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(currentItems.enumerated()), id: \.element.id) { index, item in
                        itemRow(item, at: index)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 16)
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
                    isStreaming: isCurrentThreadStreaming,
                    onSend: {
                        let outgoing = composerText
                        composerText = ""
                        conversationStore.sendMessage(outgoing, in: threadStore.selectedThreadID)
                    },
                    onAbort: {
                        conversationStore.abortStreaming(in: threadStore.selectedThreadID)
                    }
                )
            }
            .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
        }
        .sheet(isPresented: $isShowingSettings) {
            SettingsView()
        }
    }

    @ViewBuilder
    private func itemRow(_ item: ConversationItem, at index: Int) -> some View {
        let topPadding = topSpacing(for: item, at: index)

        Group {
            switch item {
            case .userMessage(let userMessage):
                UserMessageBubbleView(item: userMessage)

            case .thought(let thought):
                ThoughtCardView(item: thought)

            case .toolCall(let tool):
                ToolCallCardView(tool: tool)

            case .assistantMessage(let assistant):
                AssistantMarkdownView(
                    markdown: assistant.markdown,
                    isStreaming: assistant.isStreaming,
                    tone: .primary
                )
            }
        }
        .padding(.top, topPadding)
    }

    private func topSpacing(for item: ConversationItem, at index: Int) -> CGFloat {
        guard index > 0 else { return 0 }
        let previous = currentItems[index - 1]

        switch (previous, item) {
        case (.thought, .thought),
             (.thought, .toolCall),
             (.toolCall, .toolCall),
             (.toolCall, .thought):
            return 6
        case (_, .userMessage):
            return 22
        case (.userMessage, _):
            return 16
        case (_, .assistantMessage):
            return 14
        case (.assistantMessage, _):
            return 14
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
