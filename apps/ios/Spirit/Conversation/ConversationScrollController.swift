import CoreGraphics
import Foundation
import Observation
import SwiftUI

struct ConversationScrollConfig: Equatable, Sendable {
    /// Visual top breathing room above a newly sent user bubble (matches content top padding).
    var sendTopInset: CGFloat = 8
    /// Maximum clearance above the bottom composer bar where live streaming output starts following.
    var maxFollowThreshold: CGFloat = 74
    /// Minimum follow clearance when the viewport is compressed (e.g. software keyboard visible).
    var minFollowThreshold: CGFloat = 28
    /// Fraction of the visible viewport height used as the streaming follow threshold before clamping.
    var followThresholdViewportRatio: CGFloat = 0.12
    /// Distance from the bottom edge within which downward user scrolling re-arms streaming follow.
    var rearmFollowTolerance: CGFloat = 48
    /// Sub-point tolerance to ignore floating-point noise.
    var epsilon: CGFloat = 0.5
    /// Minimum upward movement during user scrolling to release auto-follow / shrink compensation.
    var upwardScrollReleaseDelta: CGFloat = 1.0

    func followThreshold(for viewportHeight: CGFloat) -> CGFloat {
        guard viewportHeight > 0 else { return 0 }
        let proportional = viewportHeight * followThresholdViewportRatio
        return min(maxFollowThreshold, max(minFollowThreshold, proportional))
    }
}

enum ConversationScrollCommand: Equatable, Sendable {
    case scrollTo(y: CGFloat, kind: Kind)

    enum Kind: Equatable, Sendable {
        case sendToTop
        case streamFollow
        case resetTop
    }
}

/// Pure, testable state machine implementing Spirit's send-to-top cancellable scroll compensation
/// and threshold-based streaming tail follow.
struct ConversationScrollEngine: Equatable, Sendable {
    var config: ConversationScrollConfig

    var baseContentHeight: CGFloat = 0
    var viewportHeight: CGFloat = 0
    var scrollTop: CGFloat = 0

    /// Highest normalized `scrollTop` currently backed by cancellable bottom compensation.
    /// Zero indicates no active compensation.
    var ceilingScrollTop: CGFloat = 0
    /// Current temporary bottom spacer height in points.
    var compensationHeight: CGFloat = 0

    /// User message waiting for its initial layout `minY` right after send.
    var pendingSendUserMessageID: UUID? = nil
    /// Whether live streaming output may automatically follow once crossing the threshold.
    var isFollowingTail: Bool = false
    /// Whether the active thread currently has an in-flight streaming turn.
    var isStreaming: Bool = false

    init(config: ConversationScrollConfig = .init()) {
        self.config = config
    }

    mutating func resetForThreadChange() -> ConversationScrollCommand {
        ceilingScrollTop = 0
        compensationHeight = 0
        pendingSendUserMessageID = nil
        isFollowingTail = false
        isStreaming = false
        return .scrollTo(y: 0, kind: .resetTop)
    }

    mutating func beginSend(userMessageID: UUID) {
        pendingSendUserMessageID = userMessageID
        isFollowingTail = true
        isStreaming = true
    }

    mutating func updateStreaming(_ streaming: Bool) {
        isStreaming = streaming
    }

    /// Resolves the send-to-top scroll target once the newly sent user bubble reports its layout `minY`
    /// in the scroll content coordinate space.
    mutating func handleSentBubbleLayout(
        messageID: UUID,
        bubbleTopY: CGFloat
    ) -> ConversationScrollCommand? {
        guard pendingSendUserMessageID == messageID else { return nil }
        pendingSendUserMessageID = nil

        let targetY = max(0, bubbleTopY - config.sendTopInset)
        if targetY <= config.epsilon {
            ceilingScrollTop = 0
            compensationHeight = 0
            if scrollTop > config.epsilon {
                return .scrollTo(y: 0, kind: .sendToTop)
            }
            return nil
        }

        ceilingScrollTop = targetY
        recomputeCompensation()
        return .scrollTo(y: targetY, kind: .sendToTop)
    }

    /// Updates the measured height of real conversation content (excluding the compensation spacer).
    /// Shrinks cancellable compensation monotonically while content fills the screen, and smoothly
    /// follows once streaming output crosses the threshold above the composer.
    mutating func updateBaseContentHeight(
        _ newHeight: CGFloat,
        isUserInteracting: Bool
    ) -> ConversationScrollCommand? {
        let sanitized = max(0, newHeight)
        guard abs(sanitized - baseContentHeight) > config.epsilon else { return nil }

        let grew = sanitized > baseContentHeight + config.epsilon
        baseContentHeight = sanitized

        if grew,
           isStreaming,
           isFollowingTail,
           !isUserInteracting,
           pendingSendUserMessageID == nil,
           viewportHeight > config.epsilon
        {
            let threshold = config.followThreshold(for: viewportHeight)
            let desiredFollowY = max(0, baseContentHeight + threshold - viewportHeight)

            // Only start moving the viewport once the streaming tail actually crosses the threshold
            // below the current send-top ceiling (or above current scrollTop after re-arming).
            let currentAnchor = ceilingScrollTop > config.epsilon ? ceilingScrollTop : scrollTop
            if desiredFollowY > currentAnchor + config.epsilon {
                ceilingScrollTop = desiredFollowY
                recomputeCompensation()
                return .scrollTo(y: desiredFollowY, kind: .streamFollow)
            }
        }

        recomputeCompensation()
        return nil
    }

    /// Processes scroll viewport metrics from `onScrollGeometryChange`.
    /// - Parameters:
    ///   - viewportHeight: Visible scroll area height (`containerSize.height - insets.top - insets.bottom`).
    ///   - scrollTop: Normalized scroll top (`contentOffset.y + contentInsets.top`).
    ///   - isUserDriven: True when scroll phase is `.interacting` or `.decelerating`.
    ///   - isActivelyDragging: True when scroll phase is `.interacting`.
    mutating func updateViewport(
        viewportHeight: CGFloat,
        scrollTop: CGFloat,
        isUserDriven: Bool,
        isActivelyDragging: Bool
    ) {
        let previousScrollTop = self.scrollTop
        let previousViewportHeight = self.viewportHeight

        self.viewportHeight = max(0, viewportHeight)
        self.scrollTop = scrollTop

        if abs(self.viewportHeight - previousViewportHeight) > config.epsilon,
           ceilingScrollTop > config.epsilon
        {
            recomputeCompensation()
        }

        guard isUserDriven else { return }

        let maxScrollTop = max(0, baseContentHeight + compensationHeight - self.viewportHeight)
        let deltaY = scrollTop - previousScrollTop
        let isWithinScrollableBounds = scrollTop < maxScrollTop - config.upwardScrollReleaseDelta

        // Upward user scroll releases auto-follow and irreversibly cancels bottom compensation.
        // Ignore bounce-back from bottom rubber-banding (where scrollTop >= maxScrollTop).
        let movedUpward = deltaY < -config.upwardScrollReleaseDelta && isWithinScrollableBounds
        let draggedAboveCeiling = isActivelyDragging
            && ceilingScrollTop > config.epsilon
            && scrollTop < ceilingScrollTop - config.upwardScrollReleaseDelta

        if movedUpward || draggedAboveCeiling {
            isFollowingTail = false

            let clampedScrollTop = max(0, scrollTop)
            if ceilingScrollTop > clampedScrollTop + config.epsilon {
                ceilingScrollTop = clampedScrollTop
                recomputeCompensation()
            }
            return
        }

        // Scrolling back down near the bottom while streaming re-arms auto-follow.
        if deltaY > config.epsilon, isStreaming, !isFollowingTail {
            let distanceFromBottom = maxScrollTop - scrollTop
            if distanceFromBottom <= config.rearmFollowTolerance {
                isFollowingTail = true
            }
        }
    }

    private mutating func recomputeCompensation() {
        guard ceilingScrollTop > config.epsilon, viewportHeight > config.epsilon else {
            ceilingScrollTop = 0
            compensationHeight = 0
            return
        }

        let raw = ceilingScrollTop + viewportHeight - baseContentHeight
        if raw > config.epsilon {
            compensationHeight = raw
        } else {
            compensationHeight = 0
            ceilingScrollTop = 0
        }
    }
}

struct ConversationScrollMetrics: Equatable, Sendable {
    var scrollTop: CGFloat
    var viewportHeight: CGFloat
    var topInset: CGFloat

    init(geometry: ScrollGeometry) {
        self.topInset = geometry.contentInsets.top
        self.scrollTop = geometry.contentOffset.y + geometry.contentInsets.top
        // `ScrollGeometry.containerSize` is already inset-adjusted (excluding safe area,
        // `.safeAreaBar` chrome, and the software keyboard). Subtracting `contentInsets`
        // here would double-subtract top + bottom insets.
        self.viewportHeight = max(0, geometry.containerSize.height)
    }
}

/// MainActor SwiftUI bridge for `ConversationScrollEngine`.
/// Keeps `compensationHeight` observable on its own property so only the bottom spacer view
/// invalidates during 120Hz upward compensation cancellation.
@Observable
@MainActor
final class ConversationScrollController {
    private(set) var compensationHeight: CGFloat = 0
    private(set) var pendingSendUserMessageID: UUID? = nil

    @ObservationIgnored private var engine = ConversationScrollEngine()
    @ObservationIgnored private var scrollPhase: ScrollPhase = .idle
    @ObservationIgnored private var pendingCommand: ConversationScrollCommand? = nil
    @ObservationIgnored private var flushScheduled = false
    @ObservationIgnored var onScrollCommand: ((ConversationScrollCommand) -> Void)?

    private var isUserDrivenPhase: Bool {
        scrollPhase == .interacting || scrollPhase == .decelerating
    }

    private var isUserInteractingPhase: Bool {
        scrollPhase == .tracking || scrollPhase == .interacting
    }

    func resetForThreadChange() {
        let command = engine.resetForThreadChange()
        syncPublishedState()
        enqueue(command)
    }

    func beginSend(userMessageID: UUID) {
        engine.beginSend(userMessageID: userMessageID)
        syncPublishedState()
    }

    func updateStreaming(_ streaming: Bool) {
        engine.updateStreaming(streaming)
    }

    func updateScrollPhase(_ phase: ScrollPhase) {
        scrollPhase = phase
        if phase == .interacting {
            // Cancel any queued programmatic scroll the instant the user starts dragging.
            pendingCommand = nil
        }
    }

    func updateScrollMetrics(_ metrics: ConversationScrollMetrics) {
        engine.updateViewport(
            viewportHeight: metrics.viewportHeight,
            scrollTop: metrics.scrollTop,
            isUserDriven: isUserDrivenPhase,
            isActivelyDragging: scrollPhase == .interacting
        )
        syncPublishedState()
    }

    func updateBaseContentHeight(_ height: CGFloat) {
        let command = engine.updateBaseContentHeight(
            height,
            isUserInteracting: isUserInteractingPhase
        )
        syncPublishedState()
        if let command {
            enqueue(command)
        }
    }

    func handleSentBubbleLayout(messageID: UUID, bubbleTopY: CGFloat) {
        let command = engine.handleSentBubbleLayout(
            messageID: messageID,
            bubbleTopY: bubbleTopY
        )
        syncPublishedState()
        if let command {
            enqueue(command)
        }
    }

    private func syncPublishedState() {
        if abs(compensationHeight - engine.compensationHeight) > 0.01 {
            compensationHeight = engine.compensationHeight
        }
        if pendingSendUserMessageID != engine.pendingSendUserMessageID {
            pendingSendUserMessageID = engine.pendingSendUserMessageID
        }
    }

    /// Coalesces scroll commands to the next main-actor turn so SwiftUI commits any newly added
    /// bottom compensation spacer height to `UIScrollView.contentSize` before `scrollTo(y:)` runs.
    private func enqueue(_ command: ConversationScrollCommand) {
        if let existing = pendingCommand,
           case .scrollTo(_, .sendToTop) = existing,
           case .scrollTo(_, .streamFollow) = command
        {
            return
        }

        pendingCommand = command
        guard !flushScheduled else { return }
        flushScheduled = true

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.flushScheduled = false
            guard let next = self.pendingCommand else { return }
            self.pendingCommand = nil

            // Never override an active user drag if the user touched down before the flush ran.
            if self.isUserInteractingPhase, case .scrollTo(_, let kind) = next, kind != .resetTop {
                return
            }
            self.onScrollCommand?(next)
        }
    }
}
