import SwiftUI
import UIKit

struct ConversationView: View {
    let remoteController: RemoteHostController
    var onSettingsPresented: () -> Void = {}
    var onSettingsDismissed: () -> Void = {}

    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.scenePhase) private var scenePhase

    @State private var scrollController = ConversationScrollController()
    @State private var scrollPosition = ScrollPosition(edge: .top)
    @State private var isSidebarOpen = false
    @State private var isShowingSettings = false
    @State private var isShowingModelPicker = false
    @State private var isShowingAttachSheet = false
    @State private var shouldFocusComposerAfterAttachDismiss = false
    @State private var composerFocusTrigger = 0

    private var composerText: Binding<String> {
        let sessionID = activeSessionID
        return Binding(
            get: { conversationStore.draft(for: sessionID) },
            set: { conversationStore.setDraft($0, for: sessionID) }
        )
    }

    nonisolated private static let scrollContentCoordinateSpace = "conversation-scroll-content"

    private var threadStore: ThreadListStore {
        remoteController.threadStore
    }

    private var conversationStore: ConversationStore {
        remoteController.conversationStore
    }

    private var modelPickerStore: ModelPickerStore {
        remoteController.modelPickerStore
    }

    private var activeSessionID: String? {
        remoteController.viewingSessionID ?? threadStore.selectedThreadID
    }

    private var currentItems: [ConversationItem] {
        conversationStore.items(for: activeSessionID)
    }

    private var threadHeaderInfo: ConversationThreadHeaderInfo? {
        ConversationThreadHeaderInfo.resolve(
            items: currentItems,
            selectedThread: threadStore.selectedThread,
            activeSessionDisplayName: remoteController.isActiveSessionDraft ? nil : remoteController.activeSessionDisplayName,
            fallbackWorkspaceName: remoteController.currentWorkspaceName
        )
    }

    private var currentScopeKey: String {
        activeSessionID ?? "draft"
    }

    private var renderItems: [ConversationRenderItem] {
        ConversationProcessGrouper.buildRenderItems(
            from: currentItems,
            scopeKey: currentScopeKey,
            isBusy: isCurrentThreadStreaming
        )
    }

    private var isCurrentThreadStreaming: Bool {
        conversationStore.isStreaming(for: activeSessionID)
    }

    private var activePendingApproval: PendingApprovalRequest? {
        conversationStore.pendingApproval(for: activeSessionID)
    }

    private var activePendingQuestions: PendingQuestionsRequest? {
        conversationStore.pendingQuestions(for: activeSessionID)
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
                isOpen: isSidebarOpen,
                onSelectThread: { sessionID in
                    remoteController.openThread(sessionID)
                    if horizontalSizeClass == .compact {
                        withAnimation(.spring(response: 0.34, dampingFraction: 0.88, blendDuration: 0)) {
                            isSidebarOpen = false
                        }
                    }
                },
                onNewThread: {
                    remoteController.startNewThread()
                    scrollController.resetForThreadChange()
                    if horizontalSizeClass == .compact {
                        withAnimation(.spring(response: 0.34, dampingFraction: 0.88, blendDuration: 0)) {
                            isSidebarOpen = false
                        }
                    }
                },
                onOpenSettings: {
                    isShowingSettings = true
                    onSettingsPresented()
                },
                onTogglePin: { sessionID, pinned in
                    remoteController.togglePin(sessionID: sessionID, pinned: pinned)
                },
                onRenameThread: { sessionID, newTitle in
                    remoteController.renameThread(sessionID: sessionID, to: newTitle)
                },
                onDeleteThread: { sessionID in
                    remoteController.deleteThread(sessionID: sessionID)
                }
            )
        } content: {
            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 0) {
                    VStack(alignment: .leading, spacing: 0) {
                        let rendered = renderItems
                        ForEach(Array(rendered.enumerated()), id: \.element.id) { index, renderItem in
                            renderRow(renderItem, at: index, in: rendered)
                        }
                    }
                    .id(currentScopeKey)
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
                HStack(spacing: 12) {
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

                    HStack(spacing: 0) {
                        Spacer(minLength: 0)
                        if let threadHeaderInfo {
                            ConversationThreadHeaderPill(info: threadHeaderInfo)
                                .transition(.scale(scale: 0.92).combined(with: .opacity))
                        }
                        Spacer(minLength: 0)
                    }
                    .animation(
                        .spring(response: 0.34, dampingFraction: 0.86),
                        value: threadHeaderInfo
                    )

                    if threadHeaderInfo != nil {
                        Menu {
                            Button("conversation.fork", systemImage: "arrow.triangle.branch") {
                                Task { await remoteController.forkThread() }
                            }
                            .disabled(!remoteController.canFork)
                        } label: {
                            Image(systemName: "ellipsis")
                                .font(.system(size: 17, weight: .medium))
                                .foregroundStyle(.primary)
                                .frame(width: 44, height: 44)
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: .circle)
                        .accessibilityLabel("conversation.more_actions")
                    }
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
                                remoteController.resolveApproval(decision)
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
                            onSubmit: { answers in
                                dismissKeyboard()
                                remoteController.submitQuestions(answers)
                            },
                            onSkip: {
                                dismissKeyboard()
                                remoteController.skipQuestions()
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
                            text: composerText,
                            prediction: remoteController.composerPrediction,
                            canSubmit: remoteController.canSubmit,
                            canSwitchModel: remoteController.canSwitchModel,
                            isReadOnly: remoteController.isReadOnly,
                            directMedia: remoteController.directMedia,
                            modelName: modelPickerStore.selectedModelName,
                            isStreaming: isCurrentThreadStreaming,
                            isEmptyThread: currentItems.isEmpty,
                            workspaceName: remoteController.currentWorkspaceName,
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
                                let outgoing = composerText.wrappedValue
                                if let sentID = remoteController.sendMessage(outgoing) {
                                    composerText.wrappedValue = ""
                                    scrollController.beginSend(userMessageID: sentID)
                                }
                            },
                            onAbort: {
                                remoteController.abortCurrentTurn()
                            }
                        )
                        // Keep marked text and native undo history scoped to their thread.
                        .id(activeSessionID)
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
            .onChange(
                of: scenePhase == .background ? nil : remoteController.predictionSessionID,
                initial: true
            ) { _, sessionID in
                remoteController.updatePredictionInterest(sessionID: sessionID)
            }
            .onDisappear {
                remoteController.updatePredictionInterest(sessionID: nil)
            }
            .onChange(of: activeSessionID) { oldID, _ in
                if !(oldID == nil && scrollController.pendingSendUserMessageID != nil) {
                    scrollController.resetForThreadChange()
                }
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
        .alert("conversation.fork_failed", isPresented: Bindable(remoteController).showForkError) {
            Button("common.ok", role: .cancel) {}
        }
        .sheet(isPresented: $isShowingSettings, onDismiss: onSettingsDismissed) {
            SettingsView(remoteController: remoteController)
        }
        .sheet(isPresented: $isShowingModelPicker) {
            ModelPickerSheetView(
                store: modelPickerStore,
                onSelectModel: { option in
                    remoteController.selectModel(option)
                }
            )
            .task { await remoteController.refreshModelCatalog() }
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
    private func renderRow(
        _ renderItem: ConversationRenderItem,
        at index: Int,
        in rendered: [ConversationRenderItem]
    ) -> some View {
        let topPadding = topSpacing(for: renderItem, at: index, in: rendered)

        Group {
            switch renderItem {
            case .item(let itemIndex, _):
                if currentItems.indices.contains(itemIndex) {
                    singleItemView(currentItems[itemIndex])
                }

            case .processGroup(let group):
                ProcessGroupCardView(group: group, items: currentItems)

            case .standaloneExecute(let itemIndex, _, let children):
                if currentItems.indices.contains(itemIndex),
                   case .toolCall(let tool) = currentItems[itemIndex]
                {
                    StandaloneExecuteCardView(tool: tool, children: children)
                }
            }
        }
        .padding(.top, topPadding)
    }

    @ViewBuilder
    private func singleItemView(_ item: ConversationItem) -> some View {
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
            if let media = tool.media {
                GeneratedMediaView(media: media, generating: tool.phase.showsShimmer, controller: remoteController)
                    .id(remoteController.deviceStore.selectedDeviceID)
            } else {
                ToolCallCardView(tool: tool)
            }

        case .assistantMessage(let assistant):
            AssistantMarkdownView(
                markdown: assistant.markdown,
                isStreaming: assistant.isStreaming,
                tone: assistant.isError ? .error : .primary
            )
            .equatable()
        }
    }

    private func representativeItem(for renderItem: ConversationRenderItem) -> ConversationItem? {
        switch renderItem {
        case .item(let itemIndex, _):
            return currentItems.indices.contains(itemIndex) ? currentItems[itemIndex] : nil
        case .processGroup(let group):
            guard let lastIndex = group.itemIndices.last, currentItems.indices.contains(lastIndex) else {
                return nil
            }
            return currentItems[lastIndex]
        case .standaloneExecute(let itemIndex, _, _):
            return currentItems.indices.contains(itemIndex) ? currentItems[itemIndex] : nil
        }
    }

    private func topSpacing(
        for renderItem: ConversationRenderItem,
        at index: Int,
        in rendered: [ConversationRenderItem]
    ) -> CGFloat {
        guard index > 0,
              let previous = representativeItem(for: rendered[index - 1]),
              let current = representativeItem(for: renderItem)
        else {
            return 0
        }

        switch (previous, current) {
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
    ConversationView(
        remoteController: RemoteHostController(
            deviceStore: DeviceStore(devices: [], credentialStore: InMemoryDeviceCredentialStore())
        )
    )
    .preferredColorScheme(.light)
}

#Preview("Dark") {
    ConversationView(
        remoteController: RemoteHostController(
            deviceStore: DeviceStore(devices: [], credentialStore: InMemoryDeviceCredentialStore())
        )
    )
    .preferredColorScheme(.dark)
}
