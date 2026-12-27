import Foundation
import Observation

@Observable
@MainActor
final class ConversationStore {
    private static let draftSessionKey = "__draft__"

    private struct PendingOptimisticUserBubble {
        let id: UUID
        let text: String
        let minServerMessageID: Int
    }

    @ObservationIgnored private var timelineCache = RemoteSnapshotMapper.TimelineCache()
    @ObservationIgnored private var cachedTimelineID: String?
    private var drafts: [String: String] = [:]
    private(set) var itemsBySessionID: [String: [ConversationItem]]
    private(set) var isBusyBySessionID: [String: Bool] = [:]
    private(set) var pendingApprovalBySessionID: [String: PendingApprovalRequest] = [:]
    private(set) var pendingQuestionsBySessionID: [String: PendingQuestionsRequest] = [:]

    /// Preserves optimistic user bubble UUIDs until the server confirms those messages so
    /// send-to-top scroll alignment and SwiftUI row identity stay flicker-free.
    @ObservationIgnored private var pendingOptimisticUserBubbles: [String: [PendingOptimisticUserBubble]] = [:]
    @ObservationIgnored private var mappedOptimisticIDsBySession: [String: [Int: UUID]] = [:]
    @ObservationIgnored private var maxKnownServerUserMessageIDBySession: [String: Int] = [:]
    @ObservationIgnored private var lastServerBusyBySessionID: [String: Bool] = [:]

    init(itemsBySessionID: [String: [ConversationItem]] = [:]) {
        self.itemsBySessionID = itemsBySessionID
    }

    func draft(for sessionID: String?) -> String {
        drafts[key(for: sessionID)] ?? ""
    }

    func setDraft(_ text: String, for sessionID: String?) {
        drafts[key(for: sessionID)] = text.isEmpty ? nil : text
    }

    // Text entered while reset or the first submit is in flight belongs to
    // the new session as soon as the host assigns its ID.
    func moveDraft(from source: String?, to destination: String) {
        let sourceKey = key(for: source)
        let destinationKey = key(for: destination)
        guard sourceKey != destinationKey, drafts[destinationKey] == nil else { return }
        drafts[destinationKey] = drafts.removeValue(forKey: sourceKey)
    }

    func items(for sessionID: String?) -> [ConversationItem] {
        itemsBySessionID[key(for: sessionID)] ?? []
    }

    func isStreaming(for sessionID: String?) -> Bool {
        isBusyBySessionID[key(for: sessionID)] == true
    }

    func pendingApproval(for sessionID: String?) -> PendingApprovalRequest? {
        pendingApprovalBySessionID[key(for: sessionID)]
    }

    func pendingQuestions(for sessionID: String?) -> PendingQuestionsRequest? {
        pendingQuestionsBySessionID[key(for: sessionID)]
    }

    @discardableResult
    func appendOptimisticUserMessage(_ rawText: String, in sessionID: String?) -> UUID? {
        let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        let storageKey = key(for: sessionID)
        let bubble = UserMessageItem(text: trimmed, isNewlySent: true)
        var current = itemsBySessionID[storageKey] ?? []
        current.append(.userMessage(bubble))
        itemsBySessionID[storageKey] = current
        let minServerMessageID = maxKnownServerUserMessageIDBySession[storageKey] ?? Int.min
        pendingOptimisticUserBubbles[storageKey, default: []].append(
            PendingOptimisticUserBubble(
                id: bubble.id,
                text: trimmed,
                minServerMessageID: minServerMessageID
            )
        )
        isBusyBySessionID[storageKey] = true
        return bubble.id
    }

    func rollbackOptimisticUserMessage(id: UUID, in sessionID: String?) {
        let storageKey = key(for: sessionID)
        if var pending = pendingOptimisticUserBubbles[storageKey] {
            pending.removeAll { $0.id == id }
            pendingOptimisticUserBubbles[storageKey] = pending.isEmpty ? nil : pending
        }
        if var items = itemsBySessionID[storageKey] {
            items.removeAll { item in
                if case .userMessage(let userMsg) = item {
                    return userMsg.id == id
                }
                return false
            }
            itemsBySessionID[storageKey] = items
        }
        let hasPendingOptimistic = !(pendingOptimisticUserBubbles[storageKey]?.isEmpty ?? true)
        let hasLiveServerBusy = lastServerBusyBySessionID[storageKey] == true
            && pendingApprovalBySessionID[storageKey] == nil
            && pendingQuestionsBySessionID[storageKey] == nil
        isBusyBySessionID[storageKey] = hasPendingOptimistic || hasLiveServerBusy
    }

    func migratePendingOptimisticBubbles(from sourceSessionID: String?, to destinationSessionID: String?) {
        let sourceKey = key(for: sourceSessionID)
        let destinationKey = key(for: destinationSessionID)
        guard sourceKey != destinationKey else { return }

        if let pending = pendingOptimisticUserBubbles[sourceKey], !pending.isEmpty {
            let destMinID = maxKnownServerUserMessageIDBySession[destinationKey] ?? Int.min
            let migrated = pending.map { entry in
                PendingOptimisticUserBubble(
                    id: entry.id,
                    text: entry.text,
                    minServerMessageID: destMinID
                )
            }
            pendingOptimisticUserBubbles[destinationKey, default: []].append(contentsOf: migrated)
        }
        if let destinationSessionID { moveDraft(from: sourceSessionID, to: destinationSessionID) }
        resetSession(sourceSessionID)
    }

    func clearPendingApproval(for sessionID: String?) {
        pendingApprovalBySessionID[key(for: sessionID)] = nil
    }

    func clearPendingQuestions(for sessionID: String?) {
        pendingQuestionsBySessionID[key(for: sessionID)] = nil
    }

    func applySnapshot(_ snapshot: RemoteDesktopSnapshot) {
        let sessionKey = key(for: snapshot.activeSession?.sessionId)
        if cachedTimelineID != sessionKey {
            timelineCache = .init()
            cachedTimelineID = sessionKey
        }
        var mappedItems = RemoteSnapshotMapper.mapConversationItems(from: snapshot.conversation, cache: &timelineCache)

        // Match any optimistic user bubbles to their confirmed server message IDs so SwiftUI
        // keeps the exact same row UUID during the send-to-top spring animation.
        let serverUserMessages = snapshot.conversation.messages.filter { $0.role == "user" && $0.queued != true }
        var idOverrides = mappedOptimisticIDsBySession[sessionKey] ?? [:]

        if let optimisticQueue = pendingOptimisticUserBubbles[sessionKey], !optimisticQueue.isEmpty {
            var remaining: [PendingOptimisticUserBubble] = []
            for optimistic in optimisticQueue {
                if let match = serverUserMessages.first(where: {
                    $0.id > optimistic.minServerMessageID
                        && $0.content.trimmingCharacters(in: .whitespacesAndNewlines) == optimistic.text
                        && idOverrides[$0.id] == nil
                }) {
                    idOverrides[match.id] = optimistic.id
                } else {
                    remaining.append(optimistic)
                }
            }
            mappedOptimisticIDsBySession[sessionKey] = idOverrides
            if remaining.isEmpty {
                pendingOptimisticUserBubbles[sessionKey] = nil
            } else {
                pendingOptimisticUserBubbles[sessionKey] = remaining
            }
        }

        if let maxServerID = serverUserMessages.map(\.id).max() {
            maxKnownServerUserMessageIDBySession[sessionKey] = max(
                maxKnownServerUserMessageIDBySession[sessionKey] ?? Int.min,
                maxServerID
            )
        }

        if !idOverrides.isEmpty {
            var serverIDByStableUUID: [UUID: Int] = [:]
            for msg in serverUserMessages {
                let stable = RemoteSnapshotMapper.stableUUID(namespace: "user", key: "\(msg.id)")
                serverIDByStableUUID[stable] = msg.id
            }
            mappedItems = mappedItems.map { item in
                if case .userMessage(let userMsg) = item,
                   let serverID = serverIDByStableUUID[userMsg.id],
                   let preservedID = idOverrides[serverID]
                {
                    return .userMessage(
                        UserMessageItem(id: preservedID, text: userMsg.text, isNewlySent: false)
                    )
                }
                return item
            }
        }

        // Preserve any still-unconfirmed optimistic bubbles if the snapshot raced ahead of submit.
        if let stillPending = pendingOptimisticUserBubbles[sessionKey], !stillPending.isEmpty {
            for pending in stillPending {
                mappedItems.append(.userMessage(UserMessageItem(id: pending.id, text: pending.text, isNewlySent: true)))
            }
        }

        if itemsBySessionID[sessionKey] != mappedItems { itemsBySessionID[sessionKey] = mappedItems }
        let approval = snapshot.conversation.pendingToolApproval.map(RemoteSnapshotMapper.mapPendingApproval)
        let questions = snapshot.conversation.pendingQuestions.map(RemoteSnapshotMapper.mapPendingQuestions)
        pendingApprovalBySessionID[sessionKey] = approval
        pendingQuestionsBySessionID[sessionKey] = questions
        lastServerBusyBySessionID[sessionKey] = snapshot.conversation.isBusy
        // Matches web behavior: composer shows stop button while busy and not waiting on user card.
        isBusyBySessionID[sessionKey] = (snapshot.conversation.isBusy || pendingOptimisticUserBubbles[sessionKey] != nil)
            && approval == nil && questions == nil
    }

    func resetSession(_ sessionID: String?) {
        let storageKey = key(for: sessionID)
        if cachedTimelineID == storageKey { timelineCache = .init() }
        drafts[storageKey] = nil
        itemsBySessionID[storageKey] = []
        isBusyBySessionID[storageKey] = false
        pendingApprovalBySessionID[storageKey] = nil
        pendingQuestionsBySessionID[storageKey] = nil
        pendingOptimisticUserBubbles[storageKey] = nil
        mappedOptimisticIDsBySession[storageKey] = nil
        maxKnownServerUserMessageIDBySession[storageKey] = nil
        lastServerBusyBySessionID[storageKey] = nil
    }

    func clearAll() {
        timelineCache = .init()
        cachedTimelineID = nil
        drafts = [:]
        itemsBySessionID = [:]
        isBusyBySessionID = [:]
        pendingApprovalBySessionID = [:]
        pendingQuestionsBySessionID = [:]
        pendingOptimisticUserBubbles = [:]
        mappedOptimisticIDsBySession = [:]
        maxKnownServerUserMessageIDBySession = [:]
        lastServerBusyBySessionID = [:]
    }

    private func key(for sessionID: String?) -> String {
        guard let trimmed = sessionID?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty
        else {
            return Self.draftSessionKey
        }
        return trimmed
    }
}
