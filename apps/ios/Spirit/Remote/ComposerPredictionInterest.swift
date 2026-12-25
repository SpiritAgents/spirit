import Foundation

/// Each appearance owns its consumer. An in-flight registration must finish before
/// its release, even when another composer has already subscribed to the same turn.
@MainActor
final class ComposerPredictionInterest {
    let sessionID: String
    private let send: @Sendable (Bool) async -> Void
    private var registration: Task<Void, Never>?

    init(sessionID: String, client: SpiritRemoteClient, origin: URL, token: String) {
        self.sessionID = sessionID
        let consumerID = UUID()
        send = { active in
            // Prediction support is optional and must not affect connection status.
            try? await client.setComposerPredictionInterest(
                origin: origin, token: token, sessionID: sessionID, consumerID: consumerID, active: active
            )
        }
        register()
    }

    func register() {
        registration = Task { [registration, send] in
            await registration?.value
            await send(true)
        }
    }

    deinit {
        Task { [registration, send] in
            await registration?.value
            await send(false)
        }
    }
}
