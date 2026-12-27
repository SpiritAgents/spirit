import Foundation
import SwiftUI
import Testing
@testable import Spirit

// MARK: - Offline MockURLProtocol

private final class RemoteMockURLProtocol: URLProtocol, @unchecked Sendable {
    typealias Handler = @Sendable (URLRequest) throws -> (HTTPURLResponse, Data)

    private final class Registry: @unchecked Sendable {
        private let lock = NSLock()
        private var handlers: [String: Handler] = [:]

        func register(id: String, handler: @escaping Handler) {
            lock.withLock { handlers[id] = handler }
        }

        func unregister(id: String) {
            lock.withLock { _ = handlers.removeValue(forKey: id) }
        }

        func handler(for id: String) -> Handler? {
            lock.withLock { handlers[id] }
        }
    }

    private static let registry = Registry()

    static func register(id: String, handler: @escaping Handler) {
        registry.register(id: id, handler: handler)
    }

    static func unregister(id: String) {
        registry.unregister(id: id)
    }

    static func makeSession(id: String) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [RemoteMockURLProtocol.self]
        config.httpAdditionalHeaders = ["X-Mock-Suite": id]
        return URLSession(configuration: config)
    }

    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    private let stateLock = NSLock()
    private var isStopped = false

    override func startLoading() {
        let suiteID = request.value(forHTTPHeaderField: "X-Mock-Suite") ?? ""
        guard let handler = Self.registry.handler(for: suiteID) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotFindHost))
            return
        }

        var capturedRequest = request
        if capturedRequest.httpBody == nil && capturedRequest.httpBodyStream != nil {
            capturedRequest.httpBody = requestBodyData(capturedRequest)
        }
        let immutableRequest = capturedRequest

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            do {
                let (response, data) = try handler(immutableRequest)
                guard !self.checkStopped() else { return }
                self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                if !data.isEmpty {
                    self.client?.urlProtocol(self, didLoad: data)
                }
                self.client?.urlProtocolDidFinishLoading(self)
            } catch {
                guard !self.checkStopped() else { return }
                self.client?.urlProtocol(self, didFailWithError: error)
            }
        }
    }

    override func stopLoading() {
        stateLock.withLock { isStopped = true }
    }

    private func checkStopped() -> Bool {
        stateLock.withLock { isStopped }
    }
}

private func requestBodyData(_ request: URLRequest) -> Data {
    if let body = request.httpBody {
        return body
    }
    guard let stream = request.httpBodyStream else { return Data() }
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while stream.hasBytesAvailable {
        let count = stream.read(&buffer, maxLength: buffer.count)
        if count <= 0 { break }
        data.append(buffer, count: count)
    }
    return data
}

private func minimalSnapshotJSON(
    sessionID: String = "sess-1",
    displayName: String = "Session One",
    workspaceRoot: String = "/Users/dev/project-alpha",
    providerRevision: Int = 0,
    revision: Int = 1,
    isBusy: Bool = false
) -> Data {
    let json = """
    {
      "sessionListRevision": 3,
      "workspaceRoot": "\(workspaceRoot)",
      "userHomeDirectory": "/Users/dev",
      "workspaceBinding": "project",
      "runtimeReady": true,
      "config": {
        "providerRevision": \(providerRevision),
        "providers": [{ "id": "prov-a", "label": "Provider Alpha", "provider": "alpha" }],
        "models": [
          {
            "providerId": "prov-a",
            "ref": { "providerId": "prov-a", "name": "core-1" },
            "name": "core-1"
          }
        ],
        "activeModel": { "providerId": "prov-a", "name": "core-1" },
        "activeApiKeyConfigured": true
      },
      "conversation": {
        "revision": \(revision),
        "messages": [],
        "isBusy": \(isBusy ? "true" : "false")
      },
      "activeSession": {
        "sessionId": "\(sessionID)",
        "displayName": "\(displayName)"
      }
    }
    """
    return Data(json.utf8)
}

// MARK: - SpiritRemoteClient Tests

@Test("SpiritRemoteClient handles bootstrap 200, 403 approval-required, and 401 unauthorized")
func remoteClientBootstrapStates() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    let origin = try #require(URL(string: "http://127.0.0.1:7788/"))
    let token = "test-device-token"

    final class AttemptCounter: @unchecked Sendable {
        private let lock = NSLock()
        var count = 0
        func next() -> Int {
            lock.withLock {
                count += 1
                return count
            }
        }
    }
    let counter = AttemptCounter()

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        #expect(url.path == "/api/bootstrap")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)")
        #expect(request.value(forHTTPHeaderField: "User-Agent") == "Spirit/1.0 (iPhone; iOS 18.0)")

        let bodyObj = try #require(
            try JSONSerialization.jsonObject(with: requestBodyData(request)) as? [String: Any]
        )
        #expect(bodyObj["isolateSession"] as? Bool == true)
        #expect(bodyObj["locale"] as? String == "zh-Hans")

        switch counter.next() {
        case 1:
            let resp = HTTPURLResponse(url: url, statusCode: 403, httpVersion: nil, headerFields: nil)!
            let payload = Data(#"{"code":"DEVICE_APPROVAL_REQUIRED","pairingId":"pair-42"}"#.utf8)
            return (resp, payload)
        case 2:
            let resp = HTTPURLResponse(url: url, statusCode: 401, httpVersion: nil, headerFields: nil)!
            let payload = Data(#"{"code":"TOKEN_REQUIRED","error":"A valid device token is required."}"#.utf8)
            return (resp, payload)
        default:
            let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (resp, minimalSnapshotJSON(sessionID: "sess-boot", displayName: "Boot Session"))
        }
    }

    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session, userAgent: "Spirit/1.0 (iPhone; iOS 18.0)")

    await #expect(throws: SpiritRemoteError.approvalRequired(pairingID: "pair-42")) {
        _ = try await client.bootstrap(origin: origin, token: token, locale: "zh-Hans")
    }

    await #expect(throws: SpiritRemoteError.unauthorized(message: "A valid device token is required.")) {
        _ = try await client.bootstrap(origin: origin, token: token, locale: "zh-Hans")
    }

    let snapshot = try await client.bootstrap(origin: origin, token: token, locale: "zh-Hans")
    #expect(snapshot.activeSession?.sessionId == "sess-boot")
    #expect(snapshot.config.activeModel == RemoteModelRef(providerId: "prov-a", name: "core-1"))
}

@Test("SpiritRemoteClient encodes session, approval, questions, and model commands accurately")
func remoteClientCommandPayloads() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    final class Recorder: @unchecked Sendable {
        private let lock = NSLock()
        var entries: [(method: String, path: String, body: [String: Any]?)] = []
        func append(_ entry: (String, String, [String: Any]?)) {
            lock.withLock { entries.append(entry) }
        }
    }
    let recorder = Recorder()

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        let rawBody = requestBodyData(request)
        let parsedBody = rawBody.isEmpty ? nil : (try? JSONSerialization.jsonObject(with: rawBody) as? [String: Any])
        recorder.append((request.httpMethod ?? "", url.path, parsedBody))

        let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        switch url.path {
        case "/api/sessions":
            return (
                resp,
                Data(#"[{"sessionId":"s1","displayName":"First","modifiedAtUnixMs":1700000000000,"workspaceRoot":"/Users/dev/app"}]"#.utf8)
            )
        case "/api/providers/instances":
            return (
                resp,
                Data(#"{"instances":[{"id":"prov-a","provider":"alpha","label":"Alpha","enabled":true,"status":"ready","models":[{"name":"m1"}]}]}"#.utf8)
            )
        default:
            return (resp, minimalSnapshotJSON())
        }
    }

    let origin = try #require(URL(string: "http://127.0.0.1:7788/"))
    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)

    let sessions = try await client.listSessions(origin: origin, token: "tok")
    #expect(sessions.count == 1)
    #expect(sessions.first?.sessionId == "s1")

    _ = try await client.openSession(origin: origin, token: "tok", sessionID: "s1")
    _ = try await client.replyPendingApproval(
        origin: origin,
        token: "tok",
        requestID: "req-1",
        sessionID: "s1",
        decision: .allow(rememberConfig: true)
    )
    _ = try await client.replyPendingQuestions(
        origin: origin,
        token: "tok",
        requestID: "q-1",
        sessionID: "s1",
        result: .answered([
            RemoteAskQuestionsAnswerPayload(questionId: "q1", selectedOptionIds: ["opt-a"], customText: "Extra"),
        ])
    )
    _ = try await client.switchSessionModel(
        origin: origin,
        token: "tok",
        sessionID: "s1",
        modelRef: RemoteModelRef(providerId: "prov-a", name: "m1")
    )
    let instances = try await client.listProviderInstances(origin: origin, token: "tok", locale: "en")
    #expect(instances.instances.first?.id == "prov-a")

    #expect(recorder.entries.count == 6)
    #expect(recorder.entries[1].path == "/api/sessions/open")
    #expect(recorder.entries[1].body?["sessionId"] as? String == "s1")

    #expect(recorder.entries[2].path == "/api/approval")
    let decision = try #require(recorder.entries[2].body?["decision"] as? [String: Any])
    #expect(decision["kind"] as? String == "allow")
    #expect(decision["remember"] as? String == "config")

    #expect(recorder.entries[3].path == "/api/questions")
    let qResult = try #require(recorder.entries[3].body?["result"] as? [String: Any])
    #expect(qResult["status"] as? String == "answered")

    #expect(recorder.entries[4].path == "/api/sessions/split/model")
    let modelRef = try #require(recorder.entries[4].body?["modelRef"] as? [String: Any])
    #expect(modelRef["providerId"] as? String == "prov-a")
    #expect(modelRef["name"] as? String == "m1")
}

@Test("SpiritRemoteClient streams NDJSON events and distinguishes snapshot invalidation from tab and page events")
func remoteClientEventStreamParsing() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        #expect(url.path == "/api/events")
        let resp = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: nil,
            headerFields: ["Content-Type": "application/x-ndjson"]
        )!
        let body = """

        {"kind":"full","seq":1,"snapshot":{"sessionListRevision":1}}
        {"kind":"workspace-tool-tabs","windowId":"main"}
        {"kind":"extension-page-event","event":{}}
        {"kind":"conversation-delta","seq":2,"sessionId":"desktop","baseRevision":1,"revision":2}
        """
        return (resp, Data(body.utf8))
    }

    let origin = try #require(URL(string: "http://127.0.0.1:7788/"))
    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)

    var received: [String] = []
    for try await event in client.openEventStream(origin: origin, token: "tok") {
        switch event {
        case .connected: received.append("connected")
        case .snapshotInvalidated: received.append("snapshot")
        case .nonSnapshotEvent: received.append("nonSnapshot")
        }
    }

    #expect(received == ["connected", "snapshot", "nonSnapshot", "nonSnapshot", "snapshot"])
}

// MARK: - Credential Store Tests

@Test("InMemoryDeviceCredentialStore persists registry and tokens cleanly")
func credentialStorePersistence() throws {
    let store = InMemoryDeviceCredentialStore()
    let id = UUID()
    let record = PersistedDeviceRecord(
        id: id,
        name: "Host Alpha",
        originURLString: "http://127.0.0.1:7788/",
        kindRawValue: "laptop"
    )
    try store.saveRegistry(PersistedDeviceRegistry(devices: [record], selectedDeviceID: id))
    try store.saveToken("secret-token-123", for: id)

    let loaded = store.loadRegistry()
    #expect(loaded.devices == [record])
    #expect(loaded.selectedDeviceID == id)
    #expect(store.loadToken(for: id) == "secret-token-123")

    store.deleteToken(for: id)
    #expect(store.loadToken(for: id) == nil)
}

// MARK: - RemoteSnapshotMapper Tests

@Test("RemoteSnapshotMapper maps sessions, conversation items, diffs, approvals, questions, and models")
func remoteSnapshotMapperCoverage() throws {
    // 1. Workspace naming
    #expect(
        RemoteSnapshotMapper.workspaceDisplayName(
            workspaceRoot: "/Users/dev/spirit/",
            userHomeDirectory: "/Users/dev",
            workspaceBinding: "project"
        ) == "spirit"
    )
    #expect(
        RemoteSnapshotMapper.workspaceDisplayName(
            workspaceRoot: "/Users/dev",
            userHomeDirectory: "/Users/dev",
            workspaceBinding: "project"
        ) == nil
    )
    #expect(
        RemoteSnapshotMapper.workspaceDisplayName(
            workspaceRoot: "/Users/dev/spirit",
            userHomeDirectory: "/Users/dev",
            workspaceBinding: "none"
        ) == nil
    )
    #expect(
        RemoteSnapshotMapper.workspaceDisplayName(
            workspaceRoot: #"C:\Users\dev\spirit\"#,
            userHomeDirectory: #"C:\Users\dev"#,
            workspaceBinding: "project"
        ) == "spirit"
    )
    #expect(
        RemoteSnapshotMapper.workspaceDisplayName(
            workspaceRoot: #"C:\Users\dev\"#,
            userHomeDirectory: #"C:\Users\dev"#,
            workspaceBinding: "project"
        ) == nil
    )

    // Diagnostics tool mapping ("get_diagnostics")
    let diagnosticsTool = RemoteSnapshotMapper.mapToolCall(
        RemoteToolBlockSnapshot(
            toolCallId: "tc-diag",
            toolName: "get_diagnostics",
            phase: "succeeded",
            headline: "Checked diagnostics",
            outputExcerpt: "src/app.ts:10: error TS1005"
        ),
        messageID: 42
    )
    #expect(diagnosticsTool.activeHeadlineKey == "tool.diagnostics_succeeded")
    #expect(diagnosticsTool.headlineOverride == nil)
    #expect(diagnosticsTool.body == .diagnostics(output: "src/app.ts:10: error TS1005"))

    // 2. Conversation mapping: avoids duplicating live thinking when pending message already has aux.thinking
    let convWithLiveMessageThinking = RemoteConversationSnapshot(
        revision: 4,
        messages: [
            RemoteConversationMessageSnapshot(
                id: 1,
                role: "user",
                content: "Inspect README",
                tool: nil,
                aux: nil,
                pending: false,
                queued: false
            ),
            RemoteConversationMessageSnapshot(
                id: 2,
                role: "assistant",
                content: "",
                tool: RemoteToolBlockSnapshot(
                    toolCallId: "tc-edit",
                    toolName: "edit_file",
                    phase: "succeeded",
                    headline: "Edited README.md",
                    headlineDetail: "README.md",
                    editLineDelta: RemoteEditLineDelta(added: 1, removed: 1),
                    fileChangeDiff: RemoteFileChangeDiff(path: "README.md", before: "old\nline", after: "new\nline")
                ),
                aux: RemoteMessageAuxSnapshot(thinking: "Planning edit", compaction: nil, turnError: nil),
                pending: false,
                queued: false
            ),
            RemoteConversationMessageSnapshot(
                id: 3,
                role: "assistant",
                content: "",
                tool: nil,
                aux: RemoteMessageAuxSnapshot(thinking: "Still reasoning...", compaction: nil, turnError: nil),
                pending: true,
                queued: false
            ),
            RemoteConversationMessageSnapshot(
                id: 4,
                role: "user",
                content: "Queued follow-up",
                tool: nil,
                aux: nil,
                pending: false,
                queued: true
            ),
        ],
        pendingAuxState: RemotePendingAssistantAux(kind: "thinking", statusText: "| Thinking…", detailText: nil),
        pendingToolApproval: nil,
        pendingQuestions: nil,
        isBusy: true
    )

    let mappedItems = RemoteSnapshotMapper.mapConversationItems(from: convWithLiveMessageThinking)
    // Expect: user(1), thought(2), toolCall(2), live thought(3). Queued message(4) skipped, pendingAuxState not duplicated.
    #expect(mappedItems.count == 4)
    if case .toolCall(let tool) = mappedItems[2] {
        #expect(tool.toolName == "edit_file")
        #expect(tool.lineDelta == ToolLineDelta(added: 1, removed: 1))
        if case .fileDiff(let path, let lines) = tool.body {
            #expect(path == "README.md")
            #expect(lines.contains(where: { $0.kind == .removed && $0.text == "-old" }))
            #expect(lines.contains(where: { $0.kind == .added && $0.text == "+new" }))
        } else {
            Issue.record("Expected fileDiff body for edit_file")
        }
    } else {
        Issue.record("Expected toolCall at index 2")
    }
    if case .thought(let liveThought) = mappedItems[3] {
        #expect(liveThought.isLive == true)
        #expect(liveThought.text == "Still reasoning...")
    } else {
        Issue.record("Expected live thought at index 3")
    }

    // 3. Fallback pendingAuxState when no pending message has aux.thinking
    let convWithPendingAuxOnly = RemoteConversationSnapshot(
        revision: 5,
        messages: [
            RemoteConversationMessageSnapshot(id: 1, role: "user", content: "Hi", tool: nil, aux: nil, pending: false, queued: false),
        ],
        pendingAuxState: RemotePendingAssistantAux(kind: "thinking", statusText: "| Thinking…", detailText: nil),
        pendingToolApproval: nil,
        pendingQuestions: nil,
        isBusy: true
    )
    let fallbackItems = RemoteSnapshotMapper.mapConversationItems(from: convWithPendingAuxOnly)
    #expect(fallbackItems.count == 2)
    if case .thought(let thought) = fallbackItems[1] {
        #expect(thought.isLive == true)
        #expect(thought.text.isEmpty)
    } else {
        Issue.record("Expected live fallback thought from pendingAuxState")
    }

    // 4. Approval & Questions mapping
    let approval = RemoteSnapshotMapper.mapPendingApproval(
        RemotePendingToolApprovalSnapshot(
            requestId: "ap-1",
            toolName: "Run Shell Command",
            prompt: "git status",
            shellCommand: "git status",
            hasRememberTarget: true
        )
    )
    #expect(approval.toolName == "Run Shell Command")
    #expect(approval.title == "Run Shell Command")
    #expect(approval.body == .shellCommand("git status"))
    #expect(approval.canAlwaysAllow == true)

    let plainTextApproval = RemoteSnapshotMapper.mapPendingApproval(
        RemotePendingToolApprovalSnapshot(
            requestId: "ap-2",
            toolName: "Network Request",
            prompt: "  Allow accessing local endpoint  ",
            hookMessage: nil,
            hasRememberTarget: false
        )
    )
    #expect(plainTextApproval.title == "Network Request")
    #expect(plainTextApproval.body == .plainText("Allow accessing local endpoint"))

    let hookApproval = RemoteSnapshotMapper.mapPendingApproval(
        RemotePendingToolApprovalSnapshot(
            requestId: "ap-3",
            toolName: "Custom Action",
            prompt: "Fallback prompt",
            hookMessage: "Blocked by local hook policy",
            hasRememberTarget: false
        )
    )
    #expect(hookApproval.title == "Custom Action")
    #expect(hookApproval.body == .plainText("Fallback prompt"))
    #expect(hookApproval.hookMessage == "Blocked by local hook policy")

    let levelApproval = RemoteSnapshotMapper.mapPendingApproval(
        try JSONDecoder().decode(
            RemotePendingToolApprovalSnapshot.self,
            from: Data(#"{"toolName":"Start Thread","prompt":"Run checks","requestedApprovalLevel":"bypass-approval"}"#.utf8)
        )
    )
    #expect(levelApproval.body == .requestedLevel(prompt: "Run checks", level: .bypassApproval))

    let emptyToolNameApproval = RemoteSnapshotMapper.mapPendingApproval(
        RemotePendingToolApprovalSnapshot(
            requestId: "ap-4",
            toolName: "   ",
            prompt: "Confirm operation",
            hookMessage: nil,
            hasRememberTarget: false
        )
    )
    #expect(emptyToolNameApproval.title == "Confirm operation")
    #expect(emptyToolNameApproval.body == .plainText("Confirm operation"))

    let questions = RemoteSnapshotMapper.mapPendingQuestions(
        RemotePendingQuestionsSnapshot(
            requestId: "qr-1",
            toolCallId: "tc-q1",
            toolName: "ask_questions",
            request: RemoteAskQuestionsRequestPayload(
                title: "Setup",
                questions: [
                    RemoteAskQuestionsQuestionSpec(
                        id: "q1",
                        title: "Pick a mode",
                        allowMultiple: false,
                        options: [RemoteAskQuestionsOptionSpec(id: "fast", label: "Fast", summary: "Quick path")]
                    ),
                ]
            )
        )
    )
    #expect(questions.title == "Setup")
    #expect(questions.questions.count == 1)
    #expect(questions.questions.first?.options.first?.label == "Fast")

    // 5. Model catalog grouping filters unsupported models and supersedes the bootstrap listing
    let groups = RemoteSnapshotMapper.mapModelGroups(
        instances: [
            RemoteProviderInspectedInstance(
                id: "inst-1",
                extensionId: nil,
                provider: "alpha",
                label: "Alpha Studio",
                enabled: true,
                status: "ready",
                contribution: RemoteProviderContributionSummary(
                    extensionId: nil, providerId: nil, displayName: nil, defaultDisplayName: nil, capabilities: ["chat"]
                ),
                models: [
                    RemoteProviderInspectedModel(name: "manual-1", profile: nil, isManual: true),
                    RemoteProviderInspectedModel(name: "unknown", profile: nil),
                    RemoteProviderInspectedModel(name: "core-2", profile: RemoteResolvedModelProfile(displayName: "core one", capabilities: ["languageModel"])),
                    RemoteProviderInspectedModel(name: "core-1", profile: RemoteResolvedModelProfile(displayName: "Core One", capabilities: ["languageModel"])),
                ],
                credentialsConfigured: true
            ),
            RemoteProviderInspectedInstance(
                id: "inst-down",
                extensionId: nil,
                provider: "beta",
                label: "Beta Down",
                enabled: true,
                status: "unavailable",
                contribution: nil,
                models: [RemoteProviderInspectedModel(name: "b-1", profile: nil)]
            ),
        ],
        snapshotModels: [
            RemoteModelProfileSnapshot(
                providerId: "inst-fallback",
                ref: RemoteModelRef(providerId: "inst-fallback", name: "fb-1"),
                name: "fb-1"
            ),
        ],
        snapshotProviders: [
            RemoteProviderConfigEntry(id: "inst-fallback", label: "Fallback Hub", provider: "gamma"),
        ]
    )
    #expect(groups.count == 1)
    #expect(groups[0].providerName == "Alpha Studio")
    #expect(groups[0].models.map(\.id) == ["inst-1::core-1", "inst-1::core-2", "inst-1::manual-1"])
    #expect(groups[0].models.map(\.name) == ["Core One", "core one", "manual-1"])
}

@Test("RemoteSnapshotMapper resolves host-supplied tool card copy in the app locale")
func remoteToolCardLocalization() throws {
    func decode(_ json: String) throws -> RemoteToolBlockSnapshot {
        try JSONDecoder().decode(RemoteToolBlockSnapshot.self, from: Data(json.utf8))
    }

    let card = #""toolCardHeadlines":{"en-US":{"default":"Look Up","running":"Looking Up"},"zh-Hans-CN":{"default":"查阅"},"zh-Hant-TW":{"default":"查閱"}}"#
    let running = try decode(#"{"toolName":"lookup","phase":"running","headline":"Host copy",\#(card)}"#)
    #expect(RemoteSnapshotMapper.mapToolCall(running, messageID: 1, locale: "en").headlineOverride == "Looking Up")
    #expect(RemoteSnapshotMapper.mapToolCall(running, messageID: 1, locale: "zh-Hant").headlineOverride == "查閱")
    #expect(RemoteSnapshotMapper.mapToolCall(running, messageID: 1, locale: "ja").headlineOverride == "Looking Up")
    let succeeded = try decode(#"{"toolName":"lookup","phase":"succeeded","headline":"Host copy",\#(card)}"#)
    #expect(RemoteSnapshotMapper.mapToolCall(succeeded, messageID: 1, locale: "en").headlineOverride == "Look Up")

    let action = try decode(
        #"{"toolName":"tool_call","phase":"failed","headline":"Host copy","headlineDetail":"Weekly report","mcpToolAction":"create","mcpToolDetails":{"zh-Hans-CN":"每周一"},"resultDetail":"Mondays"}"#
    )
    let mapped = RemoteSnapshotMapper.mapToolCall(action, messageID: 1, locale: "zh-Hans")
    #expect(mapped.headlineOverride == nil)
    #expect(mapped.activeHeadlineKey == "tool.create")
    #expect(mapped.detail == "Weekly report")
    #expect(mapped.resultDetail == "每周一")
    #expect(RemoteSnapshotMapper.mapToolCall(action, messageID: 1, locale: "ja").resultDetail == "Mondays")
    #expect(ProcessToolCategory.classify(mapped) == .create)
}

// MARK: - RemoteHostController Pairing & Health Tests

@Test("RemoteHostController polls 403 approval-required until approved, persists device, and probes health")
@MainActor
func remoteHostControllerPairingApprovalAndHealth() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    final class Counter: @unchecked Sendable {
        private let lock = NSLock()
        var bootstrapCalls = 0
        func nextBootstrap() -> Int {
            lock.withLock {
                bootstrapCalls += 1
                return bootstrapCalls
            }
        }
    }
    let counter = Counter()

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        switch url.path {
        case "/api/bootstrap":
            let call = counter.nextBootstrap()
            if call <= 2 {
                let resp = HTTPURLResponse(url: url, statusCode: 403, httpVersion: nil, headerFields: nil)!
                return (resp, Data(#"{"code":"DEVICE_APPROVAL_REQUIRED","pairingId":"pair-99"}"#.utf8))
            }
            let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (resp, minimalSnapshotJSON(sessionID: "sess-paired", displayName: "Paired Thread"))
        case "/api/health":
            let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (resp, Data(#"{"ok":true}"#.utf8))
        case "/api/events":
            let resp = HTTPURLResponse(
                url: url,
                statusCode: 200,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/x-ndjson"]
            )!
            return (resp, Data("\n".utf8))
        default:
            let resp = HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!
            return (resp, Data())
        }
    }

    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)
    let credentials = InMemoryDeviceCredentialStore()
    let store = DeviceStore(credentialStore: credentials)
    let controller = RemoteHostController(
        client: client,
        deviceStore: store,
        approvalPollInterval: .milliseconds(10),
        reconnectDelay: .seconds(60)
    )
    defer { controller.disconnectActiveDevice() }

    let token = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"
    let code = try #require(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(token)"))

    let paired = await controller.startPairing(with: code)
    let device = try #require(paired)
    #expect(device.name == "127.0.0.1")
    #expect(store.devices.count == 1)
    #expect(store.token(for: device.id) == token)
    #expect(controller.pairingState == .idle)
    #expect(controller.latestSnapshot?.activeSession?.sessionId == "sess-paired")

    // The mock event stream ends at once and marks the device offline; probe only after that lands.
    for _ in 0..<80 where store.selectedDevice?.status != .offline {
        try await Task.sleep(for: .milliseconds(20))
    }
    await controller.probeAllDevicesHealth()
    #expect(store.selectedDevice?.status == .online)
}

@Test("RemoteHostController refreshes catalog and manual models when the provider revision changes")
@MainActor
func remoteProviderCatalogRevision() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    final class Catalog: @unchecked Sendable {
        private let lock = NSLock()
        private var requests = 0

        func response() -> Data {
            lock.withLock {
                requests += 1
                let models = requests == 1
                    ? #"[{"name":"core-1","profile":{"capabilities":["languageModel"]},"inCatalog":true,"isManual":false}]"#
                    : #"[{"name":"core-1","profile":{"capabilities":["languageModel"]},"inCatalog":true,"isManual":false},{"name":"custom","inCatalog":false,"isManual":true}]"#
                return Data("""
                {"instances":[{"id":"prov-a","provider":"alpha","status":"ready","enabled":true,"credentialsConfigured":true,"contribution":{"capabilities":["chat"]},"models":\(models)}]}
                """.utf8)
            }
        }
    }
    let catalog = Catalog()
    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        switch url.path {
        case "/api/bootstrap": return (response, minimalSnapshotJSON())
        case "/api/poll": return (response, minimalSnapshotJSON(providerRevision: 1))
        case "/api/providers/instances": return (response, catalog.response())
        case "/api/sessions": return (response, Data("[]".utf8))
        case "/api/events": return (response, Data("\n".utf8))
        default: throw URLError(.unsupportedURL)
        }
    }
    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let controller = RemoteHostController(
        client: SpiritRemoteClient(session: session, streamSession: session),
        deviceStore: DeviceStore(credentialStore: InMemoryDeviceCredentialStore()),
        reconnectDelay: .seconds(60)
    )
    defer { controller.disconnectActiveDevice() }
    let code = try #require(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"))
    _ = await controller.startPairing(with: code)
    for _ in 0..<80 where controller.modelPickerStore.groups.first?.providerName != "alpha" {
        try await Task.sleep(for: .milliseconds(25))
    }
    #expect(controller.modelPickerStore.groups.first?.models.map(\.modelName) == ["core-1"])
    await controller.pollCurrentSession()
    for _ in 0..<80 where controller.modelPickerStore.groups.first?.models.count != 2 {
        try await Task.sleep(for: .milliseconds(25))
    }
    #expect(controller.modelPickerStore.groups.first?.models.map(\.modelName) == ["core-1", "custom"])
    #expect(controller.modelPickerStore.selectedModelID == "prov-a::core-1")
}

@Test("RemoteHostController isolates viewing session from Desktop foreground snapshots and syncs turns, approvals, questions, and models")
@MainActor
func remoteHostControllerSessionIsolationAndCommands() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    final class StateBox: @unchecked Sendable {
        private let lock = NSLock()
        var polledSessionIDs: [String?] = []
        var switchedModels: [String] = []
        var approvalDecisions: [String] = []
        func recordPoll(_ id: String?) { lock.withLock { polledSessionIDs.append(id) } }
        func recordModel(_ name: String) { lock.withLock { switchedModels.append(name) } }
        func recordApproval(_ kind: String) { lock.withLock { approvalDecisions.append(kind) } }
    }
    let state = StateBox()

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        let rawBody = requestBodyData(request)
        let body = rawBody.isEmpty ? nil : (try? JSONSerialization.jsonObject(with: rawBody) as? [String: Any])
        let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!

        switch url.path {
        case "/api/bootstrap":
            return (resp, minimalSnapshotJSON(sessionID: "ios-sess", displayName: "iOS Thread"))
        case "/api/sessions":
            return (
                resp,
                Data(#"[{"sessionId":"ios-sess","displayName":"iOS Thread","modifiedAtUnixMs":1700000000000,"workspaceRoot":"/Users/dev/project-alpha"}]"#.utf8)
            )
        case "/api/providers/instances":
            return (
                resp,
                Data(#"{"instances":[{"id":"prov-a","provider":"alpha","label":"Provider Alpha","enabled":true,"status":"ready","credentialsConfigured":true,"contribution":{"capabilities":["chat"]},"models":[{"name":"core-1","isManual":true},{"name":"core-2","isManual":true}]}]}"#.utf8)
            )
        case "/api/approval":
            if let decision = body?["decision"] as? [String: Any], let kind = decision["kind"] as? String {
                state.recordApproval(kind)
            }
            // Simulate server returning Desktop's foreground session instead of iOS's viewed session
            return (resp, minimalSnapshotJSON(sessionID: "desktop-sess", displayName: "Desktop Thread"))
        case "/api/sessions/split/model":
            if let ref = body?["modelRef"] as? [String: Any], let name = ref["name"] as? String {
                state.recordModel(name)
            }
            return (resp, minimalSnapshotJSON(sessionID: "desktop-sess", displayName: "Desktop Thread"))
        case "/api/poll":
            let requestedID = body?["sessionId"] as? String
            state.recordPoll(requestedID)
            return (resp, minimalSnapshotJSON(sessionID: requestedID ?? "ios-sess", displayName: "iOS Thread"))
        case "/api/events":
            let eventResp = HTTPURLResponse(
                url: url,
                statusCode: 200,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/x-ndjson"]
            )!
            return (eventResp, Data("\n".utf8))
        default:
            return (resp, minimalSnapshotJSON(sessionID: "ios-sess", displayName: "iOS Thread"))
        }
    }

    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)
    let credentials = InMemoryDeviceCredentialStore()
    let store = DeviceStore(credentialStore: credentials)
    let controller = RemoteHostController(
        client: client,
        deviceStore: store,
        approvalPollInterval: .milliseconds(10),
        reconnectDelay: .seconds(60),
        busyPollInterval: .milliseconds(50)
    )
    defer { controller.disconnectActiveDevice() }

    let token = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"
    let code = try #require(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(token)"))
    _ = await controller.startPairing(with: code)

    // Wait for initial sessions & inspected provider model catalog hydration
    for _ in 0..<80 where controller.threadStore.threads.isEmpty || (controller.modelPickerStore.groups.first?.models.count ?? 0) < 2 {
        try await Task.sleep(for: .milliseconds(25))
    }

    #expect(controller.viewingSessionID == "ios-sess")
    #expect(controller.threadStore.threads.count == 1)
    #expect(controller.modelPickerStore.groups.first?.models.count == 2)

    // Resolving approval must NOT hijack iOS viewingSessionID to desktop-sess, and must poll ios-sess
    controller.resolveApproval(.alwaysAllow)
    controller.selectModel(
        ModelOption(id: "prov-a::core-2", providerID: "prov-a", modelName: "core-2", name: "core-2", providerName: "Provider Alpha")
    )

    for _ in 0..<80 where state.polledSessionIDs.isEmpty || state.switchedModels.isEmpty || state.approvalDecisions.isEmpty {
        try await Task.sleep(for: .milliseconds(25))
    }

    #expect(controller.viewingSessionID == "ios-sess")
    #expect(state.approvalDecisions == ["allow"])
    #expect(state.switchedModels == ["core-2"])
    #expect(state.polledSessionIDs.contains("ios-sess"))
}

// MARK: - REM-1 Missing Session Recovery Tests

@Test("REM-1: poll mismatch recovers evicted session with a single openSession and never loops")
@MainActor
func remoteHostControllerRecoversEvictedSessionWithoutLoop() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    final class Box: @unchecked Sendable {
        private let lock = NSLock()
        var pollCount = 0
        var openCount = 0
        var resetCount = 0
        var reopened = false
        func recordPoll() -> Bool {
            lock.withLock {
                pollCount += 1
                return reopened
            }
        }
        func recordOpen() {
            lock.withLock {
                openCount += 1
                reopened = true
            }
        }
        func recordReset() { lock.withLock { resetCount += 1 } }
        func snapshot() -> (poll: Int, open: Int, reset: Int) {
            lock.withLock { (pollCount, openCount, resetCount) }
        }
    }
    let box = Box()

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        switch url.path {
        case "/api/bootstrap":
            return (resp, minimalSnapshotJSON(sessionID: "ios-evicted", displayName: "Evicted Thread"))
        case "/api/poll":
            let isReopened = box.recordPoll()
            if isReopened {
                return (resp, minimalSnapshotJSON(sessionID: "ios-evicted", displayName: "Evicted Thread"))
            }
            return (resp, minimalSnapshotJSON(sessionID: "desktop-fg", displayName: "Desktop Foreground"))
        case "/api/sessions/open":
            box.recordOpen()
            return (resp, minimalSnapshotJSON(sessionID: "ios-evicted", displayName: "Evicted Thread", revision: 2))
        case "/api/reset":
            box.recordReset()
            return (resp, minimalSnapshotJSON(sessionID: "fresh-sess", displayName: "Fresh Thread"))
        case "/api/sessions":
            return (resp, Data("[]".utf8))
        case "/api/providers/instances":
            return (resp, Data(#"{"instances":[]}"#.utf8))
        case "/api/events":
            return (resp, Data("\n".utf8))
        default:
            return (resp, minimalSnapshotJSON())
        }
    }

    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)
    let credentials = InMemoryDeviceCredentialStore()
    let store = DeviceStore(credentialStore: credentials)
    let controller = RemoteHostController(
        client: client,
        deviceStore: store,
        approvalPollInterval: .milliseconds(10),
        reconnectDelay: .seconds(60)
    )
    defer { controller.disconnectActiveDevice() }

    let token = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"
    let code = try #require(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(token)"))
    _ = await controller.startPairing(with: code)
    #expect(controller.viewingSessionID == "ios-evicted")

    await controller.pollCurrentSession()
    try await Task.sleep(for: .milliseconds(80))

    let counts = box.snapshot()
    #expect(counts.poll == 1)
    #expect(counts.open == 1)
    #expect(counts.reset == 0)
    #expect(controller.viewingSessionID == "ios-evicted")
    #expect(controller.latestSnapshot?.conversation.revision == 2)
}

@Test("REM-1: poll mismatch falls back to startNewThread when session is permanently absent without looping")
@MainActor
func remoteHostControllerFallsBackToNewThreadWhenSessionDeleted() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    final class Box: @unchecked Sendable {
        private let lock = NSLock()
        var pollCount = 0
        var openCount = 0
        var resetCount = 0
        func recordPoll() { lock.withLock { pollCount += 1 } }
        func recordOpen() { lock.withLock { openCount += 1 } }
        func recordReset() { lock.withLock { resetCount += 1 } }
        func snapshot() -> (poll: Int, open: Int, reset: Int) {
            lock.withLock { (pollCount, openCount, resetCount) }
        }
    }
    let box = Box()

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        let ok = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        switch url.path {
        case "/api/bootstrap":
            return (ok, minimalSnapshotJSON(sessionID: "deleted-sess", displayName: "Gone Thread"))
        case "/api/poll":
            box.recordPoll()
            return (ok, minimalSnapshotJSON(sessionID: "desktop-fg", displayName: "Desktop Foreground"))
        case "/api/sessions/open":
            box.recordOpen()
            let notFound = HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!
            return (notFound, Data(#"{"error":"Session not found"}"#.utf8))
        case "/api/reset":
            box.recordReset()
            return (ok, minimalSnapshotJSON(sessionID: "fresh-sess", displayName: "Fresh Thread"))
        case "/api/sessions":
            return (ok, Data("[]".utf8))
        case "/api/providers/instances":
            return (ok, Data(#"{"instances":[]}"#.utf8))
        case "/api/events":
            return (ok, Data("\n".utf8))
        default:
            return (ok, minimalSnapshotJSON())
        }
    }

    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)
    let credentials = InMemoryDeviceCredentialStore()
    let store = DeviceStore(credentialStore: credentials)
    let controller = RemoteHostController(
        client: client,
        deviceStore: store,
        approvalPollInterval: .milliseconds(10),
        reconnectDelay: .seconds(60)
    )
    defer { controller.disconnectActiveDevice() }

    let token = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"
    let code = try #require(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(token)"))
    _ = await controller.startPairing(with: code)
    #expect(controller.viewingSessionID == "deleted-sess")

    await controller.pollCurrentSession()
    for _ in 0..<80 where controller.viewingSessionID != "fresh-sess" {
        try await Task.sleep(for: .milliseconds(20))
    }
    try await Task.sleep(for: .milliseconds(80))

    let counts = box.snapshot()
    #expect(counts.poll == 1)
    #expect(counts.open == 1)
    #expect(counts.reset == 1)
    #expect(controller.viewingSessionID == "fresh-sess")
}

// MARK: - REM-4 ScenePhase Resume & Connection Lifecycle Tests

@Test("REM-4: background to active resumes event stream and catch-up sync without re-bootstrapping")
@MainActor
func remoteHostControllerScenePhaseResumePreservesSession() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    final class Box: @unchecked Sendable {
        private let lock = NSLock()
        var bootstrapCount = 0
        var eventsCount = 0
        var pollCount = 0
        var sessionsCount = 0
        func incBootstrap() { lock.withLock { bootstrapCount += 1 } }
        func incEvents() { lock.withLock { eventsCount += 1 } }
        func incPoll() { lock.withLock { pollCount += 1 } }
        func incSessions() { lock.withLock { sessionsCount += 1 } }
        func snapshot() -> (bootstrap: Int, events: Int, poll: Int, sessions: Int) {
            lock.withLock { (bootstrapCount, eventsCount, pollCount, sessionsCount) }
        }
    }
    let box = Box()

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        let ok = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        switch url.path {
        case "/api/bootstrap":
            box.incBootstrap()
            return (ok, minimalSnapshotJSON(sessionID: "sess-initial", displayName: "Initial"))
        case "/api/sessions/open":
            return (ok, minimalSnapshotJSON(sessionID: "sess-selected", displayName: "Selected"))
        case "/api/events":
            box.incEvents()
            return (ok, Data("\n".utf8))
        case "/api/poll":
            box.incPoll()
            let raw = requestBodyData(request)
            let body = try? JSONSerialization.jsonObject(with: raw) as? [String: Any]
            let requested = body?["sessionId"] as? String ?? "sess-selected"
            return (ok, minimalSnapshotJSON(sessionID: requested, displayName: "Selected", revision: 7))
        case "/api/sessions":
            box.incSessions()
            return (ok, Data("[]".utf8))
        case "/api/providers/instances":
            return (ok, Data(#"{"instances":[]}"#.utf8))
        default:
            return (ok, minimalSnapshotJSON())
        }
    }

    let origin = try #require(URL(string: "http://127.0.0.1:7788/"))
    let deviceID = UUID()
    let credentials = InMemoryDeviceCredentialStore()
    try credentials.saveToken("tok", for: deviceID)
    let store = DeviceStore(
        devices: [ManagedDevice(id: deviceID, name: "Host Alpha", origin: origin, status: .offline)],
        selectedDeviceID: deviceID,
        credentialStore: credentials
    )
    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)
    let controller = RemoteHostController(
        client: client,
        deviceStore: store,
        approvalPollInterval: .milliseconds(10),
        reconnectDelay: .seconds(60)
    )
    defer { controller.disconnectActiveDevice() }

    controller.connectActiveDeviceIfNeeded()
    for _ in 0..<80 where controller.latestSnapshot == nil || box.snapshot().events < 1 || box.snapshot().sessions < 1 {
        try await Task.sleep(for: .milliseconds(20))
    }
    #expect(box.snapshot().bootstrap == 1)

    controller.openThread("sess-selected")
    for _ in 0..<80 where controller.latestSnapshot?.activeSession?.sessionId != "sess-selected" {
        try await Task.sleep(for: .milliseconds(20))
    }

    let beforeResume = box.snapshot()
    controller.handleScenePhaseChange(.background)
    controller.handleScenePhaseChange(.active)

    for _ in 0..<80 where box.snapshot().events <= beforeResume.events
        || box.snapshot().poll <= beforeResume.poll
        || box.snapshot().sessions <= beforeResume.sessions
    {
        try await Task.sleep(for: .milliseconds(20))
    }

    let afterResume = box.snapshot()
    #expect(afterResume.bootstrap == 1)
    #expect(afterResume.events > beforeResume.events)
    #expect(afterResume.poll > beforeResume.poll)
    #expect(afterResume.sessions > beforeResume.sessions)
    #expect(controller.viewingSessionID == "sess-selected")
}

// MARK: - REM-5 Cancellation Handling Tests

@Test("REM-5: SpiritRemoteClient maps URLError.cancelled to CancellationError and probeAllDevicesHealth preserves status on cancel")
@MainActor
func remoteClientAndHealthProbeCancellation() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    final class ProbeGate: @unchecked Sendable {
        private let lock = NSLock()
        private let semaphore = DispatchSemaphore(value: 0)
        private var started = false
        func markStartedAndWait() {
            lock.withLock { started = true }
            _ = semaphore.wait(timeout: .now() + 2)
        }
        func hasStarted() -> Bool { lock.withLock { started } }
        func release() { semaphore.signal() }
    }
    let gate = ProbeGate()
    defer { gate.release() }

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        switch url.path {
        case "/api/bootstrap":
            throw URLError(.cancelled)
        case "/api/events":
            throw URLError(.cancelled)
        case "/api/health":
            gate.markStartedAndWait()
            let ok = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (ok, Data(#"{"ok":true}"#.utf8))
        default:
            throw URLError(.cancelled)
        }
    }

    let origin = try #require(URL(string: "http://127.0.0.1:7788/"))
    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)

    do {
        _ = try await client.bootstrap(origin: origin, token: "tok")
        Issue.record("Expected CancellationError from cancelled bootstrap")
    } catch is CancellationError {
        // Expected
    } catch {
        Issue.record("Expected CancellationError, got \(error)")
    }

    var streamEvents: [SpiritRemoteStreamEvent] = []
    for try await event in client.openEventStream(origin: origin, token: "tok") {
        streamEvents.append(event)
    }
    #expect(streamEvents.isEmpty)

    let deviceID = UUID()
    let credentials = InMemoryDeviceCredentialStore()
    try credentials.saveToken("tok", for: deviceID)
    let store = DeviceStore(
        devices: [ManagedDevice(id: deviceID, name: "Host Alpha", origin: origin, status: .online)],
        selectedDeviceID: deviceID,
        credentialStore: credentials
    )
    let controller = RemoteHostController(client: client, deviceStore: store)
    defer { controller.disconnectActiveDevice() }

    let probeTask = Task {
        await controller.probeAllDevicesHealth()
    }
    for _ in 0..<80 where !gate.hasStarted() {
        try await Task.sleep(for: .milliseconds(10))
    }
    probeTask.cancel()
    await probeTask.value

    #expect(store.selectedDevice?.status == .online)
}

// MARK: - REM-6 Navigation Generation & Active Poll Cancellation Tests

@Test("REM-6: stale startNewThread and deleteThread completions do not hijack newer navigation")
@MainActor
func remoteHostControllerNavigationGenerationGuards() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    final class RequestGate: @unchecked Sendable {
        private let lock = NSLock()
        private let semaphore = DispatchSemaphore(value: 0)
        private var entered = false
        func enterAndWait() {
            lock.withLock { entered = true }
            _ = semaphore.wait(timeout: .now() + 2)
        }
        func hasEntered() -> Bool { lock.withLock { entered } }
        func release() { semaphore.signal() }
    }
    let resetGate = RequestGate()
    let deleteGate = RequestGate()

    final class Box: @unchecked Sendable {
        private let lock = NSLock()
        var resetCalls = 0
        func incReset() { lock.withLock { resetCalls += 1 } }
        func snapshotReset() -> Int { lock.withLock { resetCalls } }
    }
    let box = Box()

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        let ok = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        switch url.path {
        case "/api/bootstrap":
            return (ok, minimalSnapshotJSON(sessionID: "sess-a", displayName: "Thread A"))
        case "/api/reset":
            box.incReset()
            resetGate.enterAndWait()
            return (ok, minimalSnapshotJSON(sessionID: "stale-draft", displayName: "Stale Draft"))
        case "/api/sessions/open":
            let raw = requestBodyData(request)
            let body = try? JSONSerialization.jsonObject(with: raw) as? [String: Any]
            let requested = body?["sessionId"] as? String ?? "sess-b"
            return (ok, minimalSnapshotJSON(sessionID: requested, displayName: "Thread B"))
        case "/api/sessions/delete":
            deleteGate.enterAndWait()
            return (ok, minimalSnapshotJSON(sessionID: "desktop-fg", displayName: "Desktop"))
        case "/api/sessions":
            return (ok, Data("[]".utf8))
        case "/api/providers/instances":
            return (ok, Data(#"{"instances":[]}"#.utf8))
        case "/api/events":
            return (ok, Data("\n".utf8))
        default:
            return (ok, minimalSnapshotJSON())
        }
    }
    defer {
        resetGate.release()
        deleteGate.release()
    }

    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)
    let credentials = InMemoryDeviceCredentialStore()
    let store = DeviceStore(credentialStore: credentials)
    let controller = RemoteHostController(
        client: client,
        deviceStore: store,
        approvalPollInterval: .milliseconds(10),
        reconnectDelay: .seconds(60)
    )
    defer { controller.disconnectActiveDevice() }

    let token = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"
    let code = try #require(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(token)"))
    _ = await controller.startPairing(with: code)
    #expect(controller.viewingSessionID == "sess-a")

    // Start reset (slow), then immediately switch to sess-b before reset returns.
    controller.startNewThread()
    #expect(controller.viewingSessionID == nil)
    for _ in 0..<80 where !resetGate.hasEntered() {
        try await Task.sleep(for: .milliseconds(10))
    }

    controller.openThread("sess-b")
    for _ in 0..<80 where controller.latestSnapshot?.activeSession?.sessionId != "sess-b" {
        try await Task.sleep(for: .milliseconds(20))
    }

    // Release slow reset — must NOT overwrite sess-b.
    resetGate.release()
    try await Task.sleep(for: .milliseconds(80))
    #expect(controller.viewingSessionID == "sess-b")
    #expect(controller.latestSnapshot?.activeSession?.sessionId == "sess-b")

    // Delete sess-b (slow), switch to sess-c before delete returns — must NOT call resetSession again.
    let resetsBeforeDelete = box.snapshotReset()
    controller.deleteThread(sessionID: "sess-b")
    for _ in 0..<80 where !deleteGate.hasEntered() {
        try await Task.sleep(for: .milliseconds(10))
    }
    controller.openThread("sess-c")
    for _ in 0..<80 where controller.latestSnapshot?.activeSession?.sessionId != "sess-c" {
        try await Task.sleep(for: .milliseconds(20))
    }
    deleteGate.release()
    try await Task.sleep(for: .milliseconds(80))

    #expect(controller.viewingSessionID == "sess-c")
    #expect(box.snapshotReset() == resetsBeforeDelete)
}

// MARK: - REM-7 Event Stream Connection Status & Reconnect Catch-Up Tests

@Test("REM-7: event stream keeps offline status while unreachable and triggers catch-up on connected recovery")
@MainActor
func remoteHostControllerEventStreamConnectedRecovery() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    final class Box: @unchecked Sendable {
        private let lock = NSLock()
        var allowEvents = false
        var eventAttempts = 0
        var pollCount = 0
        var sessionsCount = 0
        func nextEventAttempt() -> (attempt: Int, allowed: Bool) {
            lock.withLock {
                eventAttempts += 1
                return (eventAttempts, allowEvents)
            }
        }
        func setAllowEvents(_ allow: Bool) { lock.withLock { allowEvents = allow } }
        func incPoll() { lock.withLock { pollCount += 1 } }
        func incSessions() { lock.withLock { sessionsCount += 1 } }
        func snapshot() -> (events: Int, poll: Int, sessions: Int) {
            lock.withLock { (eventAttempts, pollCount, sessionsCount) }
        }
    }
    let box = Box()

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        let ok = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        switch url.path {
        case "/api/bootstrap":
            return (ok, minimalSnapshotJSON(sessionID: "sess-1", displayName: "Thread 1"))
        case "/api/events":
            let state = box.nextEventAttempt()
            if !state.allowed {
                throw URLError(.cannotConnectToHost)
            }
            return (ok, Data("\n".utf8))
        case "/api/poll":
            box.incPoll()
            return (ok, minimalSnapshotJSON(sessionID: "sess-1", displayName: "Thread 1", revision: 9))
        case "/api/sessions":
            box.incSessions()
            return (ok, Data("[]".utf8))
        case "/api/providers/instances":
            return (ok, Data(#"{"instances":[]}"#.utf8))
        default:
            return (ok, minimalSnapshotJSON())
        }
    }

    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)
    let credentials = InMemoryDeviceCredentialStore()
    let store = DeviceStore(credentialStore: credentials)
    let controller = RemoteHostController(
        client: client,
        deviceStore: store,
        approvalPollInterval: .milliseconds(10),
        reconnectDelay: .milliseconds(30)
    )
    defer { controller.disconnectActiveDevice() }

    let token = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"
    let code = try #require(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(token)"))
    _ = await controller.startPairing(with: code)

    // Wait for at least two failed /api/events attempts — device must stay offline without flapping online.
    for _ in 0..<80 where box.snapshot().events < 2 {
        try await Task.sleep(for: .milliseconds(15))
    }
    #expect(store.selectedDevice?.status == .offline)
    let pollsWhileOffline = box.snapshot().poll
    let sessionsBeforeRecovery = box.snapshot().sessions

    // Allow /api/events to return HTTP 200; `.connected` must transition status online and run catch-up sync.
    box.setAllowEvents(true)
    for _ in 0..<80 where box.snapshot().poll <= pollsWhileOffline || box.snapshot().sessions <= sessionsBeforeRecovery {
        try await Task.sleep(for: .milliseconds(20))
    }

    #expect(box.snapshot().poll > pollsWhileOffline)
    #expect(box.snapshot().sessions > sessionsBeforeRecovery)
    #expect(controller.latestSnapshot?.conversation.revision == 9)
}

// MARK: - UI-3, UI-4, UI-8 ConversationStore & Optimistic Rollback Tests

@Test("UI-3 & UI-8: submitUserTurn failure rolls back optimistic bubble and draft send resets draft storage")
@MainActor
func remoteHostControllerOptimisticRollbackAndDraftReset() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }

    final class Box: @unchecked Sendable {
        private let lock = NSLock()
        var failSubmit = true
        func shouldFail() -> Bool { lock.withLock { failSubmit } }
        func setFail(_ value: Bool) { lock.withLock { failSubmit = value } }
    }
    let box = Box()

    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        let ok = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        switch url.path {
        case "/api/bootstrap":
            return (ok, minimalSnapshotJSON(sessionID: "sess-1", displayName: "Thread 1"))
        case "/api/submit":
            if box.shouldFail() {
                throw URLError(.cannotConnectToHost)
            }
            let payload = """
            {
              "sessionListRevision": 4,
              "workspaceRoot": "/Users/dev/project-alpha",
              "userHomeDirectory": "/Users/dev",
              "workspaceBinding": "project",
              "runtimeReady": true,
              "config": {
                "providers": [],
                "models": [],
                "activeModel": { "providerId": "prov-a", "name": "core-1" }
              },
              "conversation": {
                "revision": 2,
                "messages": [
                  { "id": 10, "role": "user", "content": "Hello from draft", "pending": false }
                ],
                "isBusy": true
              },
              "activeSession": {
                "sessionId": "sess-from-draft",
                "displayName": "Draft Thread"
              }
            }
            """
            return (ok, Data(payload.utf8))
        case "/api/sessions":
            return (ok, Data("[]".utf8))
        case "/api/providers/instances":
            return (ok, Data(#"{"instances":[]}"#.utf8))
        case "/api/events":
            return (ok, Data("\n".utf8))
        default:
            return (ok, minimalSnapshotJSON())
        }
    }

    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)
    let credentials = InMemoryDeviceCredentialStore()
    let store = DeviceStore(credentialStore: credentials)
    let controller = RemoteHostController(
        client: client,
        deviceStore: store,
        approvalPollInterval: .milliseconds(10),
        reconnectDelay: .seconds(60)
    )
    defer { controller.disconnectActiveDevice() }

    let token = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"
    let code = try #require(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(token)"))
    _ = await controller.startPairing(with: code)

    // Failing submit rolls back optimistic bubble and restores non-busy state.
    let failedID = controller.sendMessage("Unsent prompt")
    #expect(failedID != nil)
    #expect(controller.conversationStore.items(for: "sess-1").count == 1)
    #expect(controller.conversationStore.isStreaming(for: "sess-1") == true)

    for _ in 0..<80 where !controller.conversationStore.items(for: "sess-1").isEmpty {
        try await Task.sleep(for: .milliseconds(20))
    }
    #expect(controller.conversationStore.items(for: "sess-1").isEmpty)
    #expect(controller.conversationStore.isStreaming(for: "sess-1") == false)

    // Rollback preserves busy state when live server snapshot is busy.
    let busySnapshot = RemoteDesktopSnapshot(
        sessionListRevision: 1,
        workspaceRoot: "/Users/dev/project-alpha",
        userHomeDirectory: "/Users/dev",
        workspaceBinding: "project",
        runtimeReady: true,
        runtimeError: nil,
        config: RemoteConfigSnapshot(),
        conversation: RemoteConversationSnapshot(
            revision: 1,
            messages: [],
            pendingAuxState: nil,
            pendingToolApproval: nil,
            pendingQuestions: nil,
            isBusy: true
        ),
        activeSession: RemoteActiveSessionSnapshot(
            sessionId: "sess-busy",
            displayName: "Busy",
            kind: nil,
            readOnly: nil,
            draft: nil,
            sideChat: nil
        )
    )
    controller.conversationStore.applySnapshot(busySnapshot)
    let busyOptID = try #require(controller.conversationStore.appendOptimisticUserMessage("Queued", in: "sess-busy"))
    controller.conversationStore.rollbackOptimisticUserMessage(id: busyOptID, in: "sess-busy")
    #expect(controller.conversationStore.items(for: "sess-busy").isEmpty)
    #expect(controller.conversationStore.isStreaming(for: "sess-busy") == true)

    // UI-8: sending while viewingSessionID == nil resets draft key and migrates optimistic UUID to resolvedSessionID.
    controller.startNewThread()
    box.setFail(false)
    let draftSentID = try #require(controller.sendMessage("Hello from draft"))
    controller.conversationStore.setDraft("Follow up", for: nil)
    for _ in 0..<80 where controller.viewingSessionID != "sess-from-draft" {
        try await Task.sleep(for: .milliseconds(20))
    }

    #expect(controller.conversationStore.items(for: nil).isEmpty)
    #expect(controller.conversationStore.isStreaming(for: nil) == false)
    #expect(controller.conversationStore.draft(for: "sess-from-draft") == "Follow up")
    let resolvedItems = controller.conversationStore.items(for: "sess-from-draft")
    #expect(resolvedItems.count == 1)
    #expect(resolvedItems.first?.id == draftSentID)
}

@Test("UI-4: optimistic user message does not falsely bind to older historical message with identical text")
@MainActor
func conversationStoreReconcilesRepeatedPromptByMinServerID() throws {
    let store = ConversationStore()

    func makeSnapshot(messages: [RemoteConversationMessageSnapshot], isBusy: Bool) -> RemoteDesktopSnapshot {
        RemoteDesktopSnapshot(
            sessionListRevision: 1,
            workspaceRoot: "/Users/dev/project-alpha",
            userHomeDirectory: "/Users/dev",
            workspaceBinding: "project",
            runtimeReady: true,
            runtimeError: nil,
            config: RemoteConfigSnapshot(),
            conversation: RemoteConversationSnapshot(
                revision: messages.count,
                messages: messages,
                pendingAuxState: nil,
                pendingToolApproval: nil,
                pendingQuestions: nil,
                isBusy: isBusy
            ),
            activeSession: RemoteActiveSessionSnapshot(
                sessionId: "sess-repeat",
                displayName: "Repeat Test",
                kind: nil,
                readOnly: nil,
                draft: nil,
                sideChat: nil
            )
        )
    }

    // Historical conversation already contains user message id=5 with text "continue".
    let initial = makeSnapshot(
        messages: [
            RemoteConversationMessageSnapshot(id: 5, role: "user", content: "continue", tool: nil, aux: nil, pending: false, queued: false),
            RemoteConversationMessageSnapshot(id: 6, role: "assistant", content: "Done first pass", tool: nil, aux: nil, pending: false, queued: false),
        ],
        isBusy: false
    )
    store.applySnapshot(initial)
    let oldUserUUID = try #require(store.items(for: "sess-repeat").first?.id)

    // User sends "continue" again; intermediate snapshot arrives before submit lands on server.
    let newOptimisticID = try #require(store.appendOptimisticUserMessage("continue", in: "sess-repeat"))
    store.applySnapshot(initial)

    let duringRace = store.items(for: "sess-repeat")
    #expect(duringRace.count == 3)
    #expect(duringRace[0].id == oldUserUUID)
    #expect(duringRace[2].id == newOptimisticID)

    // Server confirms the new message with id=7; optimistic UUID must bind to id=7, leaving id=5 untouched.
    let confirmed = makeSnapshot(
        messages: [
            RemoteConversationMessageSnapshot(id: 5, role: "user", content: "continue", tool: nil, aux: nil, pending: false, queued: false),
            RemoteConversationMessageSnapshot(id: 6, role: "assistant", content: "Done first pass", tool: nil, aux: nil, pending: false, queued: false),
            RemoteConversationMessageSnapshot(id: 7, role: "user", content: "continue", tool: nil, aux: nil, pending: false, queued: false),
        ],
        isBusy: true
    )
    store.applySnapshot(confirmed)

    let afterConfirm = store.items(for: "sess-repeat")
    #expect(afterConfirm.count == 3)
    #expect(afterConfirm[0].id == oldUserUUID)
    #expect(afterConfirm[2].id == newOptimisticID)
}



@Test("Composer subscriptions release after registration without cancelling a replacement consumer")
@MainActor
func composerInterestOrdering() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }
    struct Request: Decodable, Sendable {
        let sessionId: String
        let consumerId: UUID
        let active: Bool
    }
    final class Requests: @unchecked Sendable {
        private let lock = NSLock()
        private var received: [Request] = []
        let gate = DispatchSemaphore(value: 0)
        var snapshot: [Request] { lock.withLock { received } }
        func record(_ request: Request) {
            let first = lock.withLock {
                received.append(request)
                return received.count == 1
            }
            if first { _ = gate.wait(timeout: .now() + 5) }
        }
    }
    let requests = Requests()
    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        #expect(url.path == "/api/composer-prediction-interest")
        #expect(request.httpMethod == "POST")
        let payload = try JSONDecoder().decode(Request.self, from: requestBodyData(request))
        #expect(payload.sessionId == "thread")
        requests.record(payload)
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        return (response, Data(#"{"ok":true}"#.utf8))
    }
    let origin = try #require(URL(string: "http://127.0.0.1:7788/"))
    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)
    func subscribe() -> ComposerPredictionInterest {
        ComposerPredictionInterest(sessionID: "thread", client: client, origin: origin, token: "tok")
    }
    var interest: ComposerPredictionInterest? = subscribe()
    for _ in 0..<80 where requests.snapshot.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    let first = try #require(requests.snapshot.first)
    interest = subscribe()
    interest?.register()
    for _ in 0..<80 where requests.snapshot.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    let beforeRelease = requests.snapshot
    requests.gate.signal()
    #expect(beforeRelease.map(\.active) == [true, true, true])
    let second = try #require(beforeRelease.last)
    #expect(first.consumerId != second.consumerId)
    #expect(beforeRelease.dropFirst().allSatisfy { $0.consumerId == second.consumerId })
    interest = nil
    for _ in 0..<80 where requests.snapshot.count < 5 { try await Task.sleep(for: .milliseconds(10)) }
    let releases = requests.snapshot.filter { !$0.active }
    #expect(Set(releases.map(\.consumerId)) == [first.consumerId, second.consumerId])
}

@Test("Composer predictions follow the isolated session, empty draft, host setting and busy state")
@MainActor
func remoteComposerPredictions() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }
    final class Host: @unchecked Sendable {
        private let lock = NSLock()
        private var enabled = true
        private var busy = true
        func settle() { lock.withLock { busy = false } }
        func disable() { lock.withLock { enabled = false } }
        func snapshot(_ id: String) -> Data {
            let (enabled, busy) = lock.withLock { (enabled, busy) }
            return Data("""
            {
              "sessionListRevision": 1, "workspaceRoot": "/project",
              "activeSession": {"sessionId": "\(id)", "displayName": "Example"},
              "config": {"composerPredictions": \(enabled)},
              "conversation": {
                "revision": 1, "isBusy": \(busy),
                "messages": [{"id": 1, "role": "assistant", "content": "Ready", "pending": false}],
                "composerPrediction": {"sourceTurnId": "first", "suggestion": "Run the tests"}
              }
            }
            """.utf8)
        }
    }
    let host = Host()
    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        switch url.path {
        case "/api/bootstrap", "/api/poll": return (response, host.snapshot("thread"))
        case "/api/fork-session": return (response, host.snapshot("fork"))
        case "/api/config":
            let body = try JSONDecoder().decode([String: Bool].self, from: requestBodyData(request))
            #expect(body == ["composerPredictions": false])
            host.disable()
            return (response, host.snapshot("desktop"))
        case "/api/providers/instances": return (response, Data(#"{"instances":[]}"#.utf8))
        case "/api/sessions": return (response, Data("[]".utf8))
        case "/api/events": return (response, Data("\n".utf8))
        default: throw URLError(.unsupportedURL)
        }
    }
    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let controller = RemoteHostController(
        client: SpiritRemoteClient(session: session, streamSession: session),
        deviceStore: DeviceStore(credentialStore: InMemoryDeviceCredentialStore()),
        reconnectDelay: .seconds(60), busyPollInterval: .seconds(60)
    )
    defer { controller.disconnectActiveDevice() }
    let code = try #require(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"))
    _ = await controller.startPairing(with: code)
    #expect(controller.predictionSessionID == "thread")
    #expect(!controller.canFork)
    #expect(controller.composerPrediction == nil)
    host.settle()
    await controller.pollCurrentSession()
    let cached = try #require(controller.composerPrediction)
    #expect(cached.suggestion == "Run the tests")
    controller.conversationStore.setDraft(" ", for: "thread")
    #expect(controller.predictionSessionID == nil)
    #expect(controller.composerPrediction == nil)
    controller.conversationStore.setDraft("Other", for: "other")
    controller.conversationStore.setDraft("", for: "thread")
    #expect(controller.composerPrediction == cached)
    #expect(controller.conversationStore.draft(for: "other") == "Other")
    try await controller.setComposerPredictions(false)
    #expect(controller.viewingSessionID == "thread")
    #expect(controller.predictionSessionID == nil)
    #expect(controller.composerPrediction == nil)
    controller.conversationStore.setDraft("Unsent", for: "thread")
    #expect(controller.canFork)
    await controller.forkThread()
    #expect(controller.viewingSessionID == "fork")
    #expect(controller.conversationStore.draft(for: "thread") == "Unsent")
    #expect(controller.conversationStore.draft(for: "fork").isEmpty)
}

@Test("Media uses the paired origin and forks target the whole viewed thread")
func remoteMediaAndForkRequests() async throws {
    let suiteID = UUID().uuidString
    defer { RemoteMockURLProtocol.unregister(id: suiteID) }
    let origin = try #require(URL(string: "http://127.0.0.1:7788"))
    RemoteMockURLProtocol.register(id: suiteID) { request in
        let url = try #require(request.url)
        #expect(url.host == origin.host)
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer paired")
        let response = HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "image/png"]
        )!
        switch url.path {
        case "/api/generated-media":
            #expect(request.httpMethod == "GET")
            #expect(["kind=image&basename=a.png", "kind=video&basename=b.mp4"].contains(url.query))
            return (response, Data([1, 2]))
        case "/api/fork-session":
            let body = try JSONDecoder().decode([String: String].self, from: requestBodyData(request))
            #expect(body == ["sessionId": "viewed"])
            return (response, minimalSnapshotJSON(sessionID: "full"))
        default:
            throw URLError(.unsupportedURL)
        }
    }
    let client = SpiritRemoteClient(session: RemoteMockURLProtocol.makeSession(id: suiteID))
    let image = try await client.generatedMedia(
        origin: origin, token: "paired", kind: .image, reference: "spirit://generated/image/a.png"
    )
    #expect(image.data == Data([1, 2]))
    for invalid in ["https://invalid/generated-images/a.png", "spirit://generated/image/../a.png", "/generated-images/a.png?q=1"] {
        await #expect(throws: SpiritRemoteError.invalidResponse) {
            _ = try await client.generatedMedia(origin: origin, token: "paired", kind: .image, reference: invalid)
        }
    }
    await #expect(throws: SpiritRemoteError.invalidResponse) {
        _ = try await client.generatedMedia(
            origin: origin, token: "paired", kind: .video, reference: #"C:\data\generated-videos\b.mp4"#
        )
    }
    let full = try await client.forkSession(origin: origin, token: "paired", sessionID: "viewed")
    #expect(full.activeSession?.sessionId == "full")
}

@Test("Generated artifacts retain source order outside process groups and use the running verb while loading")
func generatedMediaTimeline() throws {
    let data = Data(#"""
    {
      "revision":7,"isBusy":false,
      "messages":[
        {"id":1,"role":"user","content":"Queued","pending":false,"queued":true},
        {"id":2,"role":"assistant","content":"","pending":false,"tool":{
          "toolName":"tool_call","artifact":"image","parentToolCallId":"parent","phase":"succeeded",
          "toolCardHeadlines":{"en-US":{"default":"Render","running":"Rendering","succeeded":"Rendered"}},
          "argsExcerpt":"{\"arguments\":{\"size\":\"1500x1000\"}}",
          "imagePaths":[" b.png ","a.png","b.png",""]}},
        {"id":3,"role":"assistant","content":"","pending":false,"tool":{
          "toolName":"tool_call","artifact":"video","phase":"failed","outputExcerpt":"Interrupted"}},
        {"id":4,"role":"assistant","content":"Finished","pending":false}
      ]
    }
    """#.utf8)
    let conversation = try JSONDecoder().decode(RemoteConversationSnapshot.self, from: data)
    let items = RemoteSnapshotMapper.mapConversationItems(from: conversation)
    guard case .toolCall(let first) = items.first, case .toolCall(let second) = items[1],
          case .assistantMessage(let last) = items.last else {
        Issue.record("Expected two tool cards and a completed message")
        return
    }
    #expect(first.media?.references == ["b.png", "a.png"])
    #expect(first.media?.aspectRatio == 1.5)
    #expect(first.media?.progress == "Rendering")
    #expect(second.media?.failure == "Interrupted")
    #expect(second.media?.references.isEmpty == true)
    let parent = ToolCallItem(
        toolName: "execute", toolCallID: "parent", headlineKey: "tool.execute", body: .execute(output: ""), isBackgroundTask: true
    )
    let rows = ConversationProcessGrouper.buildRenderItems(from: [.toolCall(parent)] + items, scopeKey: "scope")
    #expect(rows == [
        .standaloneExecute(index: 0, id: parent.id, children: []),
        .item(index: 1, id: first.id), .item(index: 2, id: second.id), .item(index: 3, id: last.id),
    ])
}

@Test("A cross-thread message approval displays the message even when the prompt is empty")
func crossThreadMessageApproval() throws {
    let data = Data(#"""
    {"toolName":"Send message to Review?","primaryText":"Please check the preview.","prompt":""}
    """#.utf8)
    let snapshot = try JSONDecoder().decode(RemotePendingToolApprovalSnapshot.self, from: data)
    let approval = RemoteSnapshotMapper.mapPendingApproval(snapshot)
    #expect(approval.primaryText == "Please check the preview.")
    #expect(approval.body == .none)
}

@Test("Model availability and direct generation follow host capabilities")
func modelCapabilities() throws {
    let data = Data(#"""
    {
      "id":"alpha","provider":"alpha","enabled":true,"status":"ready","credentialsConfigured":true,
      "configErrors":[],"contribution":{"capabilities":["chat"]},
      "modelCapabilities":[{"id":"render","output":"video"}],
      "models":[
        {"name":"visual","profile":{"capabilities":["render"]}},
        {"name":"mixed","profile":{"capabilities":["languageModel","render"]}},
        {"name":"manual","isManual":true},
        {"name":"empty","isManual":true,"profile":{"capabilities":[]}},
        {"name":"unavailable","profile":{"capabilities":["unknown"]}}
      ]
    }
    """#.utf8)
    var provider = try JSONDecoder().decode(RemoteProviderInspectedInstance.self, from: data)
    func catalog() -> [ModelProviderGroup] {
        RemoteSnapshotMapper.mapModelGroups(instances: [provider], snapshotModels: [], snapshotProviders: [])
    }
    let group = try #require(catalog().first)
    #expect(group.models.map(\.modelName) == ["manual", "mixed", "visual"])
    #expect(provider.directMedia(modelName: "visual") == .video)
    #expect(provider.directMedia(modelName: "mixed") == nil)
    provider.credentialsConfigured = false
    #expect(catalog().isEmpty)
    provider.credentialsConfigured = true
    provider.configErrors = ["Invalid configuration"]
    #expect(catalog().isEmpty)
}
