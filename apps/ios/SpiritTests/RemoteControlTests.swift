import Foundation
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

    override func startLoading() {
        let suiteID = request.value(forHTTPHeaderField: "X-Mock-Suite") ?? ""
        guard let handler = Self.registry.handler(for: suiteID) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotFindHost))
            return
        }

        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            if !data.isEmpty {
                client?.urlProtocol(self, didLoad: data)
            }
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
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
        "providers": [{ "id": "prov-a", "label": "Provider Alpha", "provider": "alpha" }],
        "models": [
          {
            "providerId": "prov-a",
            "ref": { "providerId": "prov-a", "name": "core-1" },
            "name": "core-1",
            "keyConfigured": true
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
    #expect(recorder.entries[1].body?["activate"] as? Bool == false)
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

@Test("SpiritRemoteClient streams NDJSON events and distinguishes snapshot invalidation from tab events")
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

        {"sessionListRevision":1}
        {"kind":"workspace-tool-tabs","windowId":"main"}
        {"kind":"extension-tab-event","event":{}}
        {"sessionListRevision":2}
        """
        return (resp, Data(body.utf8))
    }

    let origin = try #require(URL(string: "http://127.0.0.1:7788/"))
    let session = RemoteMockURLProtocol.makeSession(id: suiteID)
    let client = SpiritRemoteClient(session: session, streamSession: session)

    var received: [String] = []
    for try await event in client.openEventStream(origin: origin, token: "tok") {
        switch event {
        case .snapshotInvalidated: received.append("snapshot")
        case .nonSnapshotEvent: received.append("nonSnapshot")
        }
    }

    #expect(received == ["snapshot", "nonSnapshot", "nonSnapshot", "snapshot"])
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
                aux: RemoteMessageAuxSnapshot(thinking: "Planning edit", compaction: nil, finishTaskNotice: nil, turnError: nil),
                pending: false,
                queued: false
            ),
            RemoteConversationMessageSnapshot(
                id: 3,
                role: "assistant",
                content: "",
                tool: nil,
                aux: RemoteMessageAuxSnapshot(thinking: "Still reasoning...", compaction: nil, finishTaskNotice: nil, turnError: nil),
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
            toolName: "shell",
            prompt: "Run status check",
            shellCommand: "git status",
            hasRememberTarget: true
        )
    )
    #expect(approval.toolName == "shell")
    #expect(approval.title == "Run status check")
    #expect(approval.body == .shellCommand("git status"))
    #expect(approval.canAlwaysAllow == true)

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

    // 5. Model catalog grouping filters unavailable/disabled/delisted and appends uncovered snapshot models
    let groups = RemoteSnapshotMapper.mapModelGroups(
        instances: [
            RemoteProviderInspectedInstance(
                id: "inst-1",
                extensionId: nil,
                provider: "alpha",
                label: "Alpha Studio",
                enabled: true,
                status: "ready",
                contribution: nil,
                models: [
                    RemoteProviderInspectedModel(name: "core-1", profile: RemoteResolvedModelProfile(displayName: "Core One"), delisted: false),
                    RemoteProviderInspectedModel(name: "old-1", profile: nil, delisted: true),
                ]
            ),
            RemoteProviderInspectedInstance(
                id: "inst-down",
                extensionId: nil,
                provider: "beta",
                label: "Beta Down",
                enabled: true,
                status: "unavailable",
                contribution: nil,
                models: [RemoteProviderInspectedModel(name: "b-1", profile: nil, delisted: false)]
            ),
        ],
        snapshotModels: [
            RemoteModelProfileSnapshot(
                providerId: "inst-fallback",
                ref: RemoteModelRef(providerId: "inst-fallback", name: "fb-1"),
                name: "fb-1",
                apiBase: nil,
                keyConfigured: true
            ),
        ],
        snapshotProviders: [
            RemoteProviderConfigEntry(id: "inst-fallback", label: "Fallback Hub", provider: "gamma"),
        ]
    )
    #expect(groups.count == 2)
    #expect(groups[0].providerName == "Alpha Studio")
    #expect(groups[0].models.map(\.id) == ["inst-1::core-1"])
    #expect(groups[0].models.map(\.name) == ["Core One"])
    #expect(groups[1].providerName == "Fallback Hub")
    #expect(groups[1].models.map(\.id) == ["inst-fallback::fb-1"])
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

    await controller.probeAllDevicesHealth()
    #expect(store.selectedDevice?.status == .online)
}

