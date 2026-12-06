import SwiftUI
import UIKit

struct ConversationView: View {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    @State private var threadStore = ThreadListStore.previewSample()
    @State private var conversationStore = ConversationStore.previewSample()
    @State private var modelPickerStore = ModelPickerStore.previewSample()
    @State private var scrollController = ConversationScrollController()
    @State private var scrollPosition = ScrollPosition(edge: .top)
    @State private var isSidebarOpen = false
    @State private var isShowingSettings = false
    @State private var isShowingModelPicker = false
    @State private var isShowingAttachSheet = false
    @State private var shouldFocusComposerAfterAttachDismiss = false
    @State private var composerFocusTrigger = 0
    @State private var composerText = ""

    private static let scrollContentCoordinateSpace = "conversation-scroll-content"

    private var currentItems: [ConversationItem] {
        conversationStore.items(for: threadStore.selectedThreadID)
    }

    private var isCurrentThreadStreaming: Bool {
        conversationStore.isStreaming(for: threadStore.selectedThreadID)
    }

    private var activePendingApproval: PendingApprovalRequest? {
        conversationStore.pendingApproval(for: threadStore.selectedThreadID)
    }

    private var activePendingQuestions: PendingQuestionsRequest? {
        conversationStore.pendingQuestions(for: threadStore.selectedThreadID)
    }

    private var bottomBarStateID: String {
        if let approval = activePendingApproval {
            return "approval-\(approval.id.uuidString)"
        }
        if let questions = activePendingQuestions {
            return "questions-\(questions.id.uuidString)"
        }
        return "composer"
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
                    scrollController.resetForThreadChange()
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
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(currentItems.enumerated()), id: \.element.id) { index, item in
                            itemRow(item, at: index)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .padding(.bottom, 16)
                    .onGeometryChange(for: CGFloat.self) { proxy in
                        proxy.size.height
                    } action: { _, newHeight in
                        scrollController.updateBaseContentHeight(newHeight)
                    }

                    ScrollCompensationSpacer(controller: scrollController)
                }
                .coordinateSpace(name: Self.scrollContentCoordinateSpace)
            }
            .scrollPosition($scrollPosition)
            .onScrollPhaseChange { _, newPhase in
                scrollController.updateScrollPhase(newPhase)
            }
            .onScrollGeometryChange(for: ConversationScrollMetrics.self) { geometry in
                ConversationScrollMetrics(geometry: geometry)
            } action: { _, newMetrics in
                scrollController.updateScrollMetrics(newMetrics)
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
                Group {
                    if let pendingApproval = activePendingApproval {
                        PendingApprovalCardView(
                            request: pendingApproval,
                            onDecision: { decision in
                                dismissKeyboard()
                                conversationStore.resolveApproval(decision, in: threadStore.selectedThreadID)
                            }
                        )
                        .transition(
                            .asymmetric(
                                insertion: .move(edge: .bottom).combined(with: .opacity),
                                removal: .move(edge: .bottom).combined(with: .opacity)
                            )
                        )
                    } else if let pendingQuestions = activePendingQuestions {
                        PendingQuestionsCardView(
                            request: pendingQuestions,
                            onSubmit: { answerGroups in
                                dismissKeyboard()
                                conversationStore.submitQuestions(answerGroups, in: threadStore.selectedThreadID)
                            },
                            onSkip: {
                                dismissKeyboard()
                                conversationStore.skipQuestions(in: threadStore.selectedThreadID)
                            }
                        )
                        .transition(
                            .asymmetric(
                                insertion: .move(edge: .bottom).combined(with: .opacity),
                                removal: .move(edge: .bottom).combined(with: .opacity)
                            )
                        )
                    } else {
                        ConversationComposerView(
                            text: $composerText,
                            modelName: modelPickerStore.selectedModelName,
                            isStreaming: isCurrentThreadStreaming,
                            focusTrigger: composerFocusTrigger,
                            onAdd: {
                                dismissKeyboard()
                                isShowingAttachSheet = true
                            },
                            onSelectModel: {
                                dismissKeyboard()
                                isShowingModelPicker = true
                            },
                            onSend: {
                                let outgoing = composerText
                                composerText = ""
                                if let sentID = conversationStore.sendMessage(outgoing, in: threadStore.selectedThreadID) {
                                    scrollController.beginSend(userMessageID: sentID)
                                }
                            },
                            onAbort: {
                                conversationStore.abortStreaming(in: threadStore.selectedThreadID)
                            }
                        )
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(
                    .spring(response: 0.36, dampingFraction: 0.86, blendDuration: 0),
                    value: bottomBarStateID
                )
            }
            .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
            .onAppear {
                scrollController.onScrollCommand = { command in
                    executeScrollCommand(command)
                }
                scrollController.updateStreaming(isCurrentThreadStreaming)
            }
            .onChange(of: threadStore.selectedThreadID) { _, _ in
                scrollController.resetForThreadChange()
                scrollController.updateStreaming(isCurrentThreadStreaming)
            }
            .onChange(of: isCurrentThreadStreaming) { _, streaming in
                scrollController.updateStreaming(streaming)
            }
            .onChange(of: bottomBarStateID) { oldID, newID in
                if oldID == "composer", newID != "composer" {
                    dismissKeyboard()
                }
            }
        }
        .sheet(isPresented: $isShowingSettings) {
            SettingsView()
        }
        .sheet(isPresented: $isShowingModelPicker) {
            ModelPickerSheetView(store: modelPickerStore)
        }
        .sheet(isPresented: $isShowingAttachSheet, onDismiss: focusComposerIfRequestedAfterAttach) {
            AttachContextSheetView(
                onCompleteSelection: {
                    shouldFocusComposerAfterAttachDismiss = true
                }
            )
        }
    }

    @ViewBuilder
    private func itemRow(_ item: ConversationItem, at index: Int) -> some View {
        let topPadding = topSpacing(for: item, at: index)

        Group {
            switch item {
            case .userMessage(let userMessage):
                UserMessageBubbleView(item: userMessage)
                    .onGeometryChange(for: CGFloat.self) { proxy in
                        proxy.frame(in: .named(Self.scrollContentCoordinateSpace)).minY
                    } action: { _, bubbleTopY in
                        if userMessage.id == scrollController.pendingSendUserMessageID {
                            scrollController.handleSentBubbleLayout(
                                messageID: userMessage.id,
                                bubbleTopY: bubbleTopY
                            )
                        }
                    }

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

    private func executeScrollCommand(_ command: ConversationScrollCommand) {
        switch command {
        case .scrollTo(let y, .sendToTop):
            withAnimation(.spring(duration: 0.46, bounce: 0.0)) {
                scrollPosition.scrollTo(y: y)
            }

        case .scrollTo(let y, .streamFollow):
            withAnimation(.easeOut(duration: 0.32)) {
                scrollPosition.scrollTo(y: y)
            }

        case .scrollTo(let y, .resetTop):
            scrollPosition.scrollTo(y: y)
        }
    }

    private func focusComposerIfRequestedAfterAttach() {
        guard shouldFocusComposerAfterAttachDismiss else { return }
        shouldFocusComposerAfterAttachDismiss = false
        composerFocusTrigger += 1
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

/// Isolated bottom spacer view so updating `compensationHeight` during 120Hz upward scrolling
/// invalidates only this spacer instead of re-evaluating the entire conversation stream.
private struct ScrollCompensationSpacer: View {
    let controller: ConversationScrollController

    var body: some View {
        Color.clear
            .frame(height: controller.compensationHeight)
            .transaction { transaction in
                transaction.animation = nil
            }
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
