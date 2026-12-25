import Foundation
#if canImport(UIKit)
import UIKit
#endif

enum SpiritRemoteError: Error, Equatable, Sendable {
    case approvalRequired(pairingID: String?)
    case unauthorized(message: String)
    case httpError(statusCode: Int, code: String?, message: String)
    case networkError(String)
    case invalidResponse
}

enum SpiritRemoteStreamEvent: Equatable, Sendable {
    case connected
    case snapshotInvalidated
    case nonSnapshotEvent
}

private final class MediaRequestDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

struct RemoteMediaData: Sendable {
    let data: Data
    let mimeType: String
}

final class SpiritRemoteClient: Sendable {
    private let session: URLSession
    private let streamSession: URLSession
    private let userAgent: String

    init(
        session: URLSession? = nil,
        streamSession: URLSession? = nil,
        userAgent: String? = nil
    ) {
        if let session {
            self.session = session
        } else {
            let config = URLSessionConfiguration.default
            config.timeoutIntervalForRequest = 30
            config.timeoutIntervalForResource = 60
            config.waitsForConnectivity = false
            self.session = URLSession(configuration: config)
        }

        if let streamSession {
            self.streamSession = streamSession
        } else {
            let config = URLSessionConfiguration.default
            config.timeoutIntervalForRequest = 300
            config.timeoutIntervalForResource = 0
            config.waitsForConnectivity = false
            self.streamSession = URLSession(configuration: config)
        }

        if let userAgent {
            self.userAgent = userAgent
        } else {
            self.userAgent = Self.defaultUserAgent()
        }
    }

    private static func defaultUserAgent() -> String {
        let osVersion = ProcessInfo.processInfo.operatingSystemVersion
        let versionString = "\(osVersion.majorVersion).\(osVersion.minorVersion)"
        #if canImport(UIKit)
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let deviceTag = isPad ? "iPad" : "iPhone"
        #else
        let deviceTag = "iPhone"
        #endif
        return "Spirit/1.0 (\(deviceTag); iOS \(versionString))"
    }

    // MARK: - Endpoints

    func checkHealth(origin: URL, token: String) async throws -> Bool {
        struct HealthResponse: Decodable { let ok: Bool? }
        let response: HealthResponse = try await get(origin: origin, path: "/api/health", token: token)
        return response.ok == true
    }

    func bootstrap(
        origin: URL,
        token: String,
        locale: String? = nil,
        isolateSession: Bool = true
    ) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable {
            let isolateSession: Bool
            let locale: String?
        }
        return try await post(
            origin: origin,
            path: "/api/bootstrap",
            token: token,
            body: Body(isolateSession: isolateSession, locale: locale)
        )
    }

    func listSessions(origin: URL, token: String) async throws -> [RemoteSessionListItem] {
        try await get(origin: origin, path: "/api/sessions", token: token)
    }

    func listProviderInstances(
        origin: URL,
        token: String,
        locale: String? = nil
    ) async throws -> RemoteProviderListInstancesResponse {
        var path = "/api/providers/instances"
        if let locale, !locale.isEmpty,
           let encoded = locale.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)
        {
            path += "?locale=\(encoded)"
        }
        return try await get(origin: origin, path: path, token: token)
    }

    func openSession(
        origin: URL,
        token: String,
        sessionID: String
    ) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable {
            let sessionId: String
        }
        return try await post(
            origin: origin,
            path: "/api/sessions/open",
            token: token,
            body: Body(sessionId: sessionID)
        )
    }

    func forkSession(origin: URL, token: String, sessionID: String) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable { let sessionId: String }
        return try await post(
            origin: origin, path: "/api/fork-session", token: token, body: Body(sessionId: sessionID)
        )
    }

    func generatedMedia(
        origin: URL, token: String, kind: GeneratedMediaKind, reference: String
    ) async throws -> RemoteMediaData {
        guard let name = kind.basename(for: reference) else { throw SpiritRemoteError.invalidResponse }
        let path = "/api/generated-media?kind=\(kind.rawValue)&basename=\(name)"
        var request = try makeRequest(origin: origin, path: path, method: "GET", token: token)
        request.setValue("\(kind.rawValue)/*", forHTTPHeaderField: "Accept")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let (data, response) = try await session.data(for: request, delegate: MediaRequestDelegate())
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              let mimeType = http.mimeType, mimeType.hasPrefix("\(kind.rawValue)/"), !data.isEmpty
        else { throw SpiritRemoteError.invalidResponse }
        return RemoteMediaData(data: data, mimeType: mimeType)
    }

    func resetSession(origin: URL, token: String) async throws -> RemoteDesktopSnapshot {
        struct EmptyBody: Encodable {}
        return try await post(
            origin: origin,
            path: "/api/reset",
            token: token,
            body: EmptyBody()
        )
    }

    func deleteSession(
        origin: URL,
        token: String,
        sessionID: String
    ) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable { let sessionId: String }
        return try await post(
            origin: origin,
            path: "/api/sessions/delete",
            token: token,
            body: Body(sessionId: sessionID)
        )
    }

    func renameSession(
        origin: URL,
        token: String,
        sessionID: String,
        displayName: String
    ) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable {
            let sessionId: String
            let displayName: String
        }
        return try await post(
            origin: origin,
            path: "/api/sessions/rename",
            token: token,
            body: Body(sessionId: sessionID, displayName: displayName)
        )
    }

    func setSessionPinned(
        origin: URL,
        token: String,
        sessionID: String,
        pinned: Bool
    ) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable {
            let sessionId: String
            let pinned: Bool
        }
        return try await post(
            origin: origin,
            path: "/api/sessions/pin",
            token: token,
            body: Body(sessionId: sessionID, pinned: pinned)
        )
    }

    func poll(
        origin: URL,
        token: String,
        sessionID: String?
    ) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable { let sessionId: String? }
        return try await post(
            origin: origin,
            path: "/api/poll",
            token: token,
            body: Body(sessionId: sessionID)
        )
    }

    func setComposerPredictionInterest(
        origin: URL,
        token: String,
        sessionID: String,
        consumerID: UUID,
        active: Bool
    ) async throws {
        struct Body: Encodable {
            let sessionId: String
            let consumerId: UUID
            let active: Bool
        }
        struct Response: Decodable { let ok: Bool }
        let _: Response = try await post(
            origin: origin,
            path: "/api/composer-prediction-interest",
            token: token,
            body: Body(sessionId: sessionID, consumerId: consumerID, active: active)
        )
    }

    func setComposerPredictions(origin: URL, token: String, enabled: Bool) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable { let composerPredictions: Bool }
        return try await post(
            origin: origin, path: "/api/config", token: token, body: Body(composerPredictions: enabled)
        )
    }

    func submitUserTurn(
        origin: URL,
        token: String,
        text: String,
        sessionID: String?
    ) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable {
            let text: String
            let sessionId: String?
        }
        return try await post(
            origin: origin,
            path: "/api/submit",
            token: token,
            body: Body(text: text, sessionId: sessionID)
        )
    }

    func abortConversation(
        origin: URL,
        token: String,
        sessionID: String?
    ) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable { let sessionId: String? }
        return try await post(
            origin: origin,
            path: "/api/abort",
            token: token,
            body: Body(sessionId: sessionID)
        )
    }

    func replyPendingApproval(
        origin: URL,
        token: String,
        requestID: String?,
        sessionID: String?,
        decision: RemoteApprovalDecisionPayload
    ) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable {
            let requestId: String?
            let sessionId: String?
            let decision: RemoteApprovalDecisionPayload
        }
        return try await post(
            origin: origin,
            path: "/api/approval",
            token: token,
            body: Body(requestId: requestID, sessionId: sessionID, decision: decision)
        )
    }

    func replyPendingQuestions(
        origin: URL,
        token: String,
        requestID: String?,
        sessionID: String?,
        result: RemoteAskQuestionsResultPayload
    ) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable {
            let requestId: String?
            let sessionId: String?
            let result: RemoteAskQuestionsResultPayload
        }
        return try await post(
            origin: origin,
            path: "/api/questions",
            token: token,
            body: Body(requestId: requestID, sessionId: sessionID, result: result)
        )
    }

    func switchSessionModel(
        origin: URL,
        token: String,
        sessionID: String,
        modelRef: RemoteModelRef
    ) async throws -> RemoteDesktopSnapshot {
        struct Body: Encodable {
            let sessionId: String
            let modelRef: RemoteModelRef
        }
        return try await post(
            origin: origin,
            path: "/api/sessions/split/model",
            token: token,
            body: Body(sessionId: sessionID, modelRef: modelRef)
        )
    }

    /// Streams NDJSON event lines from `GET /api/events`.
    func openEventStream(
        origin: URL,
        token: String
    ) -> AsyncThrowingStream<SpiritRemoteStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let request = try makeRequest(origin: origin, path: "/api/events", method: "GET", token: token)
                    let (bytes, response) = try await streamSession.bytes(for: request)
                    guard let httpResponse = response as? HTTPURLResponse else {
                        continuation.finish(throwing: SpiritRemoteError.invalidResponse)
                        return
                    }
                    guard (200..<300).contains(httpResponse.statusCode) else {
                        var errorData = Data()
                        for try await byte in bytes {
                            errorData.append(byte)
                            if errorData.count > 16_384 { break }
                        }
                        continuation.finish(
                            throwing: Self.decodeError(statusCode: httpResponse.statusCode, data: errorData)
                        )
                        return
                    }

                    if Task.isCancelled {
                        continuation.finish()
                        return
                    }
                    continuation.yield(.connected)

                    // Full snapshots and deltas describe the host foreground. Both invalidate
                    // the isolated session, which is fetched using its own session ID.
                    struct EventHeader: Decodable { let kind: String }
                    let decoder = JSONDecoder()
                    for try await line in bytes.lines {
                        if Task.isCancelled { break }
                        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !trimmed.isEmpty else { continue }
                        if let kind = try? decoder.decode(EventHeader.self, from: Data(trimmed.utf8)).kind,
                           kind == "workspace-tool-tabs" || kind == "extension-page-event"
                        {
                            continuation.yield(.nonSnapshotEvent)
                        } else {
                            continuation.yield(.snapshotInvalidated)
                        }
                    }
                    continuation.finish()
                } catch {
                    if Task.isCancelled || Self.isCancellationError(error) {
                        continuation.finish()
                    } else if let remoteError = error as? SpiritRemoteError {
                        continuation.finish(throwing: remoteError)
                    } else {
                        continuation.finish(throwing: SpiritRemoteError.networkError(error.localizedDescription))
                    }
                }
            }
            continuation.onTermination = { _ in
                task.cancel()
            }
        }
    }

    // MARK: - HTTP Primitives

    private func get<T: Decodable>(
        origin: URL,
        path: String,
        token: String
    ) async throws -> T {
        let request = try makeRequest(origin: origin, path: path, method: "GET", token: token)
        return try await execute(request)
    }

    private func post<Body: Encodable, T: Decodable>(
        origin: URL,
        path: String,
        token: String,
        body: Body
    ) async throws -> T {
        var request = try makeRequest(origin: origin, path: path, method: "POST", token: token)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return try await execute(request)
    }

    private func makeRequest(
        origin: URL,
        path: String,
        method: String,
        token: String
    ) throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: origin)?.absoluteURL else {
            throw SpiritRemoteError.invalidResponse
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    private func execute<T: Decodable>(_ request: URLRequest) async throws -> T {
        if Task.isCancelled {
            throw CancellationError()
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            if Task.isCancelled || Self.isCancellationError(error) {
                throw CancellationError()
            }
            throw SpiritRemoteError.networkError(error.localizedDescription)
        }

        if Task.isCancelled {
            throw CancellationError()
        }

        guard let httpResponse = response as? HTTPURLResponse else {
            throw SpiritRemoteError.invalidResponse
        }
        guard (200..<300).contains(httpResponse.statusCode) else {
            throw Self.decodeError(statusCode: httpResponse.statusCode, data: data)
        }

        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw SpiritRemoteError.invalidResponse
        }
    }

    private static func isCancellationError(_ error: Error) -> Bool {
        if error is CancellationError {
            return true
        }
        if let urlError = error as? URLError, urlError.code == .cancelled {
            return true
        }
        let nsError = error as NSError
        return nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled
    }

    private static func decodeError(statusCode: Int, data: Data) -> SpiritRemoteError {
        let payload = try? JSONDecoder().decode(RemoteApiErrorPayload.self, from: data)
        let fallbackMessage = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let message = payload?.error ?? (fallbackMessage?.isEmpty == false ? fallbackMessage! : "HTTP \(statusCode)")

        if statusCode == 403 && payload?.code == "DEVICE_APPROVAL_REQUIRED" {
            return .approvalRequired(pairingID: payload?.pairingId)
        }
        if statusCode == 401 {
            return .unauthorized(message: message)
        }
        return .httpError(statusCode: statusCode, code: payload?.code, message: message)
    }
}
