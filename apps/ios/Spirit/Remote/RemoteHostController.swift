import Foundation
import Observation
import SwiftUI

enum PairingAttemptState: Equatable, Sendable {
    case idle
    case connecting
    case waitingApproval(pairingID: String?)
    case failed(message: String)
}

@Observable
@MainActor
final class RemoteHostController {
    let client: SpiritRemoteClient
    let deviceStore: DeviceStore
    let threadStore: ThreadListStore
    let conversationStore: ConversationStore
    let modelPickerStore: ModelPickerStore

    private var commandGeneration: UInt64?
    private var commandInFlight: Bool { commandGeneration == navigationGeneration }
    var showForkError = false
    private(set) var pairingState: PairingAttemptState = .idle
    private(set) var latestSnapshot: RemoteDesktopSnapshot?
    private(set) var viewingSessionID: String?
    private(set) var activeSessionDisplayName: String?
    private(set) var isActiveSessionDraft: Bool = false
    private(set) var currentWorkspaceName: String?

    @ObservationIgnored private var pairingTask: Task<ManagedDevice?, Never>?
    @ObservationIgnored private var pairingTaskToken: UInt64 = 0
    @ObservationIgnored private var connectionTask: Task<Void, Never>?
    @ObservationIgnored private var connectionTaskToken: UInt64 = 0
    @ObservationIgnored private var eventStreamTask: Task<Void, Never>?
    @ObservationIgnored private var eventStreamTaskToken: UInt64 = 0
    @ObservationIgnored private var busyPollTask: Task<Void, Never>?
    @ObservationIgnored private var busyPollTaskToken: UInt64 = 0
    @ObservationIgnored private var activePollTask: Task<Void, Never>?
    @ObservationIgnored private var activePollToken: UInt64 = 0
    @ObservationIgnored private var activeConnectionDeviceID: UUID?
    @ObservationIgnored private var navigationGeneration: UInt64 = 0
    @ObservationIgnored private var isResettingThread = false
    @ObservationIgnored private var attemptedMissingSessionRecoveryIDs: Set<String> = []
    @ObservationIgnored private var lastSessionListRevision: Int?
    @ObservationIgnored private var predictionInterest: ComposerPredictionInterest?
    private var cachedProviderInstances: [RemoteProviderInspectedInstance]?
    @ObservationIgnored private var needsFollowUpPoll = false
    @ObservationIgnored private let approvalPollInterval: Duration
    @ObservationIgnored private let reconnectDelay: Duration
    @ObservationIgnored private let busyPollInterval: Duration

    init(
        client: SpiritRemoteClient = SpiritRemoteClient(),
        deviceStore: DeviceStore? = nil,
        threadStore: ThreadListStore? = nil,
        conversationStore: ConversationStore? = nil,
        modelPickerStore: ModelPickerStore? = nil,
        approvalPollInterval: Duration = .seconds(1),
        reconnectDelay: Duration = .seconds(2),
        busyPollInterval: Duration = .milliseconds(150)
    ) {
        self.client = client
        self.deviceStore = deviceStore ?? DeviceStore()
        self.threadStore = threadStore ?? ThreadListStore()
        self.conversationStore = conversationStore ?? ConversationStore()
        self.modelPickerStore = modelPickerStore ?? ModelPickerStore()
        self.approvalPollInterval = approvalPollInterval
        self.reconnectDelay = reconnectDelay
        self.busyPollInterval = busyPollInterval
    }

    var currentLocaleIdentifier: String {
        Bundle.main.preferredLocalizations.first ?? Locale.current.identifier
    }

    private var activeCredentials: (deviceID: UUID, origin: URL, token: String)? {
        guard let device = deviceStore.selectedDevice,
              let origin = device.origin,
              let token = deviceStore.token(for: device.id)
        else {
            return nil
        }
        return (device.id, origin, token)
    }

    // MARK: - Pairing Handshake

    @discardableResult
    func startPairing(with code: SpiritPairingCode) async -> ManagedDevice? {
        pairingTask?.cancel()
        pairingTaskToken &+= 1
        let taskToken = pairingTaskToken
        pairingState = .connecting

        let task = Task<ManagedDevice?, Never> { [weak self] in
            guard let self else { return nil }
            defer {
                if self.pairingTaskToken == taskToken {
                    self.pairingTask = nil
                }
            }
            return await self.runPairingLoop(with: code, taskToken: taskToken)
        }
        pairingTask = task
        return await task.value
    }

    func cancelPairing() {
        pairingTaskToken &+= 1
        pairingTask?.cancel()
        pairingTask = nil
        pairingState = .idle
    }

    private func runPairingLoop(with code: SpiritPairingCode, taskToken: UInt64) async -> ManagedDevice? {
        while !Task.isCancelled, pairingTaskToken == taskToken {
            do {
                let snapshot = try await client.bootstrap(
                    origin: code.origin,
                    token: code.token,
                    locale: currentLocaleIdentifier,
                    isolateSession: true
                )
                guard !Task.isCancelled, pairingTaskToken == taskToken else { return nil }

                let device = try deviceStore.savePairedDevice(from: code)
                pairingState = .idle
                cancelConnectionTask()
                cancelEventStream()
                cancelBusyPolling()
                cancelActivePoll()
                resetRemoteViewState()
                activeConnectionDeviceID = device.id
                applyBootstrappedSnapshot(snapshot, for: device.id, origin: code.origin, token: code.token)
                return device
            } catch is CancellationError {
                if pairingTaskToken == taskToken {
                    pairingState = .idle
                }
                return nil
            } catch let error as SpiritRemoteError {
                guard pairingTaskToken == taskToken else { return nil }
                switch error {
                case .approvalRequired(let pairingID):
                    pairingState = .waitingApproval(pairingID: pairingID)
                    do {
                        try await Task.sleep(for: approvalPollInterval)
                    } catch {
                        if pairingTaskToken == taskToken {
                            pairingState = .idle
                        }
                        return nil
                    }
                case .unauthorized:
                    pairingState = .failed(message: String(localized: "pairing.error.rejected"))
                    return nil
                case .httpError(_, _, let message):
                    pairingState = .failed(message: message)
                    return nil
                case .networkError, .invalidResponse:
                    pairingState = .failed(message: String(localized: "pairing.error.unreachable"))
                    return nil
                }
            } catch {
                if pairingTaskToken == taskToken {
                    pairingState = .failed(message: error.localizedDescription)
                }
                return nil
            }
        }
        if pairingTaskToken == taskToken {
            pairingState = .idle
        }
        return nil
    }

    // MARK: - Active Host Connection Lifecycle

    func connectActiveDeviceIfNeeded() {
        guard let device = deviceStore.selectedDevice else {
            disconnectActiveDevice()
            return
        }
        if activeConnectionDeviceID == device.id,
           (connectionTask != nil || eventStreamTask != nil),
           device.status == .online || device.status == .connecting
        {
            return
        }
        connect(deviceID: device.id)
    }

    func selectDevice(_ deviceID: UUID) {
        guard deviceStore.devices.contains(where: { $0.id == deviceID }) else { return }
        let changed = deviceStore.selectedDeviceID != deviceID
        deviceStore.selectDevice(deviceID)
        if changed {
            resetRemoteViewState()
            connect(deviceID: deviceID)
        } else if deviceStore.selectedDevice?.status != .online {
            connect(deviceID: deviceID)
        }
    }

    func removeDevice(_ deviceID: UUID) {
        let wasSelected = deviceStore.selectedDevice?.id == deviceID
        if wasSelected {
            disconnectActiveDevice()
        }
        deviceStore.removeDevice(deviceID)
        if wasSelected, let next = deviceStore.selectedDevice {
            connect(deviceID: next.id)
        }
    }

    func handleScenePhaseChange(_ phase: ScenePhase) {
        switch phase {
        case .active:
            guard let device = deviceStore.selectedDevice else {
                disconnectActiveDevice()
                return
            }
            if activeConnectionDeviceID == device.id,
               latestSnapshot != nil,
               device.status != .unauthorized
            {
                if eventStreamTask == nil,
                   let origin = device.origin,
                   let token = deviceStore.token(for: device.id)
                {
                    startEventStream(for: device.id, origin: origin, token: token)
                }
                Task { [weak self] in
                    guard let self else { return }
                    await self.requestCoalescedPoll()
                    await self.refreshSessions()
                }
            } else {
                connectActiveDeviceIfNeeded()
            }
        case .background:
            cancelEventStream()
            cancelBusyPolling()
        default:
            break
        }
    }

    func probeAllDevicesHealth() async {
        let targets: [(id: UUID, origin: URL?, token: String?)] = deviceStore.devices.map { device in
            (device.id, device.origin, deviceStore.token(for: device.id))
        }

        await withTaskGroup(of: (UUID, DeviceConnectionStatus?).self) { group in
            for target in targets {
                group.addTask { [client] in
                    guard !Task.isCancelled else { return (target.id, nil) }
                    guard let origin = target.origin, let token = target.token else {
                        return (target.id, .unauthorized)
                    }
                    do {
                        let ok = try await client.checkHealth(origin: origin, token: token)
                        guard !Task.isCancelled else { return (target.id, nil) }
                        return (target.id, ok ? .online : .offline)
                    } catch is CancellationError {
                        return (target.id, nil)
                    } catch let error as SpiritRemoteError {
                        guard !Task.isCancelled else { return (target.id, nil) }
                        if case .unauthorized = error {
                            return (target.id, .unauthorized)
                        }
                        return (target.id, .offline)
                    } catch {
                        guard !Task.isCancelled else { return (target.id, nil) }
                        return (target.id, .offline)
                    }
                }
            }

            for await (deviceID, status) in group {
                guard !Task.isCancelled, let status else { continue }
                deviceStore.setStatus(status, for: deviceID)
            }
        }
    }

    func disconnectActiveDevice() {
        cancelConnectionTask()
        cancelEventStream()
        cancelBusyPolling()
        cancelActivePoll()
        activeConnectionDeviceID = nil
        resetRemoteViewState()
    }

    private func resetRemoteViewState() {
        navigationGeneration &+= 1
        isResettingThread = false
        attemptedMissingSessionRecoveryIDs.removeAll()
        latestSnapshot = nil
        viewingSessionID = nil
        activeSessionDisplayName = nil
        isActiveSessionDraft = false
        currentWorkspaceName = nil
        lastSessionListRevision = nil
        predictionInterest = nil
        mediaCache.removeAllObjects()
        showForkError = false
        cachedProviderInstances = nil
        threadStore.clear()
        conversationStore.clearAll()
        modelPickerStore.clear()
    }

    private func cancelConnectionTask() {
        connectionTaskToken &+= 1
        connectionTask?.cancel()
        connectionTask = nil
    }

    private func cancelEventStream() {
        eventStreamTaskToken &+= 1
        eventStreamTask?.cancel()
        eventStreamTask = nil
    }

    private func cancelBusyPolling() {
        busyPollTaskToken &+= 1
        busyPollTask?.cancel()
        busyPollTask = nil
    }

    private func cancelActivePoll() {
        activePollToken &+= 1
        needsFollowUpPoll = false
        activePollTask?.cancel()
        activePollTask = nil
    }

    private func connect(deviceID: UUID) {
        cancelConnectionTask()
        cancelEventStream()
        cancelBusyPolling()
        cancelActivePoll()
        activeConnectionDeviceID = deviceID

        guard let device = deviceStore.devices.first(where: { $0.id == deviceID }),
              let origin = device.origin,
              let token = deviceStore.token(for: deviceID)
        else {
            deviceStore.setStatus(.unauthorized, for: deviceID)
            return
        }

        deviceStore.setStatus(.connecting, for: deviceID)
        let taskToken = connectionTaskToken
        connectionTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.connectionTaskToken == taskToken {
                    self.connectionTask = nil
                }
            }
            do {
                let snapshot = try await self.client.bootstrap(
                    origin: origin,
                    token: token,
                    locale: self.currentLocaleIdentifier,
                    isolateSession: true
                )
                guard !Task.isCancelled,
                      self.connectionTaskToken == taskToken,
                      self.activeConnectionDeviceID == deviceID
                else { return }
                self.applyBootstrappedSnapshot(snapshot, for: deviceID, origin: origin, token: token)
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.connectionTaskToken == taskToken,
                      self.activeConnectionDeviceID == deviceID
                else { return }
                if case .unauthorized = error {
                    self.deviceStore.setStatus(.unauthorized, for: deviceID)
                } else {
                    self.deviceStore.setStatus(.offline, for: deviceID)
                }
            } catch {
                guard self.connectionTaskToken == taskToken,
                      self.activeConnectionDeviceID == deviceID
                else { return }
                self.deviceStore.setStatus(.offline, for: deviceID)
            }
        }
    }

    private func applyBootstrappedSnapshot(
        _ snapshot: RemoteDesktopSnapshot,
        for deviceID: UUID,
        origin: URL,
        token: String
    ) {
        navigationGeneration &+= 1
        isResettingThread = false
        attemptedMissingSessionRecoveryIDs.removeAll()
        viewingSessionID = snapshot.activeSession?.sessionId
        threadStore.selectThread(viewingSessionID)
        deviceStore.setStatus(.online, for: deviceID)
        lastSessionListRevision = nil
        applySnapshot(snapshot, expectedSessionID: viewingSessionID, bootstrap: true)
        startEventStream(for: deviceID, origin: origin, token: token)
    }

    // MARK: - Event Stream & Coalesced Polling

    private func startEventStream(for deviceID: UUID, origin: URL, token: String) {
        cancelEventStream()
        let taskToken = eventStreamTaskToken
        activeConnectionDeviceID = deviceID
        eventStreamTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.eventStreamTaskToken == taskToken {
                    self.eventStreamTask = nil
                }
            }
            while !Task.isCancelled,
                  self.eventStreamTaskToken == taskToken,
                  self.activeConnectionDeviceID == deviceID
            {
                do {
                    for try await event in self.client.openEventStream(origin: origin, token: token) {
                        if Task.isCancelled
                            || self.eventStreamTaskToken != taskToken
                            || self.activeConnectionDeviceID != deviceID
                        {
                            return
                        }
                        switch event {
                        case .connected:
                            let wasOffline = self.deviceStore.devices.first(where: { $0.id == deviceID })?.status == .offline
                            self.deviceStore.setStatus(.online, for: deviceID)
                            if wasOffline { self.predictionInterest?.register() }
                            // A cached prediction can be published between bootstrap
                            // and the stream's first subscription to host updates.
                            if wasOffline || self.predictionInterest != nil {
                                await self.requestCoalescedPoll()
                            }
                            if wasOffline { await self.refreshSessions() }
                        case .snapshotInvalidated:
                            await self.requestCoalescedPoll()
                        case .nonSnapshotEvent:
                            break
                        }
                    }
                    if Task.isCancelled
                        || self.eventStreamTaskToken != taskToken
                        || self.activeConnectionDeviceID != deviceID
                    {
                        return
                    }
                    self.deviceStore.setStatus(.offline, for: deviceID)
                    try? await Task.sleep(for: self.reconnectDelay)
                } catch is CancellationError {
                    return
                } catch let error as SpiritRemoteError {
                    guard self.eventStreamTaskToken == taskToken,
                          self.activeConnectionDeviceID == deviceID
                    else { return }
                    if case .unauthorized = error {
                        self.deviceStore.setStatus(.unauthorized, for: deviceID)
                        return
                    }
                    self.deviceStore.setStatus(.offline, for: deviceID)
                    try? await Task.sleep(for: self.reconnectDelay)
                } catch {
                    guard self.eventStreamTaskToken == taskToken,
                          self.activeConnectionDeviceID == deviceID
                    else { return }
                    self.deviceStore.setStatus(.offline, for: deviceID)
                    try? await Task.sleep(for: self.reconnectDelay)
                }
            }
        }
    }

    private func requestCoalescedPoll() async {
        if activePollTask != nil {
            needsFollowUpPoll = true
            return
        }
        activePollToken &+= 1
        let token = activePollToken
        let task = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.activePollToken == token {
                    self.activePollTask = nil
                    self.needsFollowUpPoll = false
                }
            }
            repeat {
                self.needsFollowUpPoll = false
                await self.pollCurrentSession()
            } while self.needsFollowUpPoll
                && !Task.isCancelled
                && self.activePollToken == token
        }
        activePollTask = task
        await task.value
    }

    func pollCurrentSession() async {
        guard let creds = activeCredentials, !isResettingThread else { return }
        let targetSessionID = viewingSessionID
        let generation = navigationGeneration
        do {
            let snapshot = try await client.poll(
                origin: creds.origin,
                token: creds.token,
                sessionID: targetSessionID
            )
            guard !Task.isCancelled,
                  activeConnectionDeviceID == creds.deviceID,
                  navigationGeneration == generation,
                  viewingSessionID == targetSessionID
            else { return }

            if let targetSessionID,
               !targetSessionID.isEmpty,
               snapshot.activeSession?.sessionId != targetSessionID
            {
                noteSessionListRevisionIfChanged(snapshot.sessionListRevision)
                await recoverMissingViewingSession(
                    targetSessionID,
                    creds: creds,
                    expectedGeneration: generation
                )
                return
            }

            if let targetSessionID {
                attemptedMissingSessionRecoveryIDs.remove(targetSessionID)
            }
            applySnapshot(snapshot, expectedSessionID: viewingSessionID)
        } catch is CancellationError {
            return
        } catch let error as SpiritRemoteError {
            guard activeConnectionDeviceID == creds.deviceID else { return }
            handleRemoteCommandError(error, deviceID: creds.deviceID)
        } catch {
            // Transient poll failures are recovered on the next event or poll tick.
        }
    }

    private func recoverMissingViewingSession(
        _ missingSessionID: String,
        creds: (deviceID: UUID, origin: URL, token: String),
        expectedGeneration: UInt64
    ) async {
        guard !attemptedMissingSessionRecoveryIDs.contains(missingSessionID) else { return }
        attemptedMissingSessionRecoveryIDs.insert(missingSessionID)

        do {
            let reopened = try await client.openSession(
                origin: creds.origin,
                token: creds.token,
                sessionID: missingSessionID
            )
            guard !Task.isCancelled,
                  activeConnectionDeviceID == creds.deviceID,
                  navigationGeneration == expectedGeneration,
                  viewingSessionID == missingSessionID
            else { return }

            if reopened.activeSession?.sessionId == missingSessionID {
                applySnapshot(reopened, expectedSessionID: missingSessionID)
                // Reopening an evicted bundle also recreates its consumer registry.
                predictionInterest?.register()
            } else {
                startNewThread()
            }
        } catch is CancellationError {
            return
        } catch let error as SpiritRemoteError {
            guard activeConnectionDeviceID == creds.deviceID else { return }
            switch error {
            case .unauthorized, .networkError:
                handleRemoteCommandError(error, deviceID: creds.deviceID)
            case .httpError, .approvalRequired, .invalidResponse:
                guard navigationGeneration == expectedGeneration,
                      viewingSessionID == missingSessionID
                else { return }
                startNewThread()
            }
        } catch {
            guard activeConnectionDeviceID == creds.deviceID,
                  navigationGeneration == expectedGeneration,
                  viewingSessionID == missingSessionID
            else { return }
            startNewThread()
        }
    }

    private func updateBusyPolling(isBusy: Bool) {
        if isBusy {
            guard busyPollTask == nil else { return }
            busyPollTaskToken &+= 1
            let taskToken = busyPollTaskToken
            busyPollTask = Task { [weak self] in
                guard let self else { return }
                defer {
                    if self.busyPollTaskToken == taskToken {
                        self.busyPollTask = nil
                    }
                }
                while !Task.isCancelled, self.busyPollTaskToken == taskToken {
                    try? await Task.sleep(for: self.busyPollInterval)
                    guard !Task.isCancelled, self.busyPollTaskToken == taskToken else { break }
                    await self.requestCoalescedPoll()
                    if self.latestSnapshot?.conversation.isBusy != true {
                        break
                    }
                }
            }
        } else {
            cancelBusyPolling()
        }
    }

    // MARK: - Snapshot Application

    private func noteSessionListRevisionIfChanged(_ revision: Int) {
        if lastSessionListRevision != revision {
            lastSessionListRevision = revision
            Task { [weak self] in
                await self?.refreshSessions()
            }
        }
    }

    private func applySnapshot(_ snapshot: RemoteDesktopSnapshot, expectedSessionID: String?, bootstrap: Bool = false) {
        let responseSessionID = snapshot.activeSession?.sessionId

        // Always notice session list updates even if the snapshot was for Desktop's foreground.
        noteSessionListRevisionIfChanged(snapshot.sessionListRevision)

        // Guard against endpoints that return Desktop's foreground snapshot instead of iOS's
        // isolated viewing session.
        if let expectedSessionID,
           !expectedSessionID.isEmpty,
           let responseSessionID,
           responseSessionID != expectedSessionID
        {
            return
        }

        if let responseSessionID, !responseSessionID.isEmpty {
            viewingSessionID = responseSessionID
            if threadStore.selectedThreadID != responseSessionID {
                threadStore.selectThread(responseSessionID)
            }
        }

        if bootstrap || latestSnapshot?.config.providerRevision != snapshot.config.providerRevision {
            Task { [weak self] in
                await self?.refreshModelCatalog()
            }
        }
        latestSnapshot = snapshot
        activeSessionDisplayName = snapshot.activeSession?.displayName
        isActiveSessionDraft = snapshot.activeSession?.draft == true
        currentWorkspaceName = RemoteSnapshotMapper.workspaceDisplayName(
            workspaceRoot: snapshot.workspaceRoot,
            userHomeDirectory: snapshot.userHomeDirectory,
            workspaceBinding: snapshot.workspaceBinding
        )

        conversationStore.applySnapshot(snapshot)

        let activeModelRef = snapshot.config.activeModel
        if cachedProviderInstances == nil {
            let fallbackGroups = RemoteSnapshotMapper.mapModelGroups(
                instances: nil,
                snapshotModels: snapshot.config.models,
                snapshotProviders: snapshot.config.providers
            )
            modelPickerStore.applyCatalog(
                groups: fallbackGroups,
                activeModelID: activeModelRef.compositeID,
                fallbackName: activeModelRef.name
            )
        } else {
            modelPickerStore.applyActiveModel(
                id: activeModelRef.compositeID,
                fallbackName: activeModelRef.name
            )
        }

        updateBusyPolling(isBusy: snapshot.conversation.isBusy)
    }

    // MARK: - Sessions & Models Queries

    func refreshSessions() async {
        guard let creds = activeCredentials else { return }
        do {
            let items = try await client.listSessions(origin: creds.origin, token: creds.token)
            guard !Task.isCancelled, activeConnectionDeviceID == creds.deviceID else { return }
            let mapped = RemoteSnapshotMapper.mapSessions(
                items,
                userHomeDirectory: latestSnapshot?.userHomeDirectory
            )
            threadStore.applyRemoteSessions(mapped)
        } catch is CancellationError {
            return
        } catch let error as SpiritRemoteError {
            guard activeConnectionDeviceID == creds.deviceID else { return }
            handleRemoteCommandError(error, deviceID: creds.deviceID)
        } catch {}
    }

    func refreshModelCatalog() async {
        guard let creds = activeCredentials else { return }
        let revision = latestSnapshot?.config.providerRevision
        do {
            let response = try await client.listProviderInstances(
                origin: creds.origin,
                token: creds.token,
                locale: currentLocaleIdentifier
            )
            guard !Task.isCancelled, activeConnectionDeviceID == creds.deviceID,
                  latestSnapshot?.config.providerRevision == revision
            else { return }
            cachedProviderInstances = response.instances
            let groups = RemoteSnapshotMapper.mapModelGroups(
                instances: response.instances,
                snapshotModels: latestSnapshot?.config.models ?? [],
                snapshotProviders: latestSnapshot?.config.providers ?? []
            )
            let activeRef = latestSnapshot?.config.activeModel ?? response.activeModel
            modelPickerStore.applyCatalog(
                groups: groups,
                activeModelID: activeRef?.compositeID,
                fallbackName: activeRef?.name
            )
        } catch is CancellationError {
            return
        } catch let error as SpiritRemoteError {
            guard activeConnectionDeviceID == creds.deviceID else { return }
            handleRemoteCommandError(error, deviceID: creds.deviceID)
        } catch {}
    }

    // MARK: - Thread Commands

    func openThread(_ sessionID: String) {
        guard let creds = activeCredentials else { return }
        navigationGeneration &+= 1
        let generation = navigationGeneration
        isResettingThread = false
        attemptedMissingSessionRecoveryIDs.remove(sessionID)
        viewingSessionID = sessionID
        threadStore.selectThread(sessionID)
        cancelBusyPolling()

        Task { [weak self] in
            guard let self else { return }
            do {
                let snapshot = try await self.client.openSession(
                    origin: creds.origin,
                    token: creds.token,
                    sessionID: sessionID
                )
                guard self.activeConnectionDeviceID == creds.deviceID,
                      self.navigationGeneration == generation,
                      self.viewingSessionID == sessionID
                else { return }
                self.applySnapshot(snapshot, expectedSessionID: sessionID)
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.handleRemoteCommandError(error, deviceID: creds.deviceID)
            } catch {}
        }
    }

    func startNewThread() {
        guard let creds = activeCredentials else { return }
        navigationGeneration &+= 1
        let generation = navigationGeneration
        isResettingThread = true
        viewingSessionID = nil
        activeSessionDisplayName = nil
        isActiveSessionDraft = true
        threadStore.selectThread(nil)
        cancelBusyPolling()

        Task { [weak self] in
            guard let self else { return }
            defer {
                if self.navigationGeneration == generation {
                    self.isResettingThread = false
                }
            }
            do {
                let snapshot = try await self.client.resetSession(
                    origin: creds.origin,
                    token: creds.token
                )
                guard self.activeConnectionDeviceID == creds.deviceID,
                      self.navigationGeneration == generation
                else { return }
                let newSessionID = snapshot.activeSession?.sessionId
                if let newSessionID { self.conversationStore.moveDraft(from: nil, to: newSessionID) }
                self.viewingSessionID = newSessionID
                self.threadStore.selectThread(newSessionID)
                self.applySnapshot(snapshot, expectedSessionID: newSessionID)
                await self.refreshSessions()
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.handleRemoteCommandError(error, deviceID: creds.deviceID)
            } catch {}
        }
    }

    func togglePin(sessionID: String, pinned: Bool) {
        guard let creds = activeCredentials else { return }
        Task { [weak self] in
            guard let self else { return }
            do {
                _ = try await self.client.setSessionPinned(
                    origin: creds.origin,
                    token: creds.token,
                    sessionID: sessionID,
                    pinned: pinned
                )
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.refreshSessions()
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.handleRemoteCommandError(error, deviceID: creds.deviceID)
                await self.refreshSessions()
            } catch {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.refreshSessions()
            }
        }
    }

    func renameThread(sessionID: String, to newTitle: String) {
        let trimmed = newTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let creds = activeCredentials else { return }
        if sessionID == viewingSessionID {
            activeSessionDisplayName = trimmed
        }
        Task { [weak self] in
            guard let self else { return }
            do {
                _ = try await self.client.renameSession(
                    origin: creds.origin,
                    token: creds.token,
                    sessionID: sessionID,
                    displayName: trimmed
                )
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.refreshSessions()
                if self.viewingSessionID == sessionID {
                    await self.requestCoalescedPoll()
                }
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.handleRemoteCommandError(error, deviceID: creds.deviceID)
                await self.refreshSessions()
            } catch {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.refreshSessions()
            }
        }
    }

    func deleteThread(sessionID: String) {
        guard let creds = activeCredentials else { return }
        let generation = navigationGeneration
        Task { [weak self] in
            guard let self else { return }
            do {
                _ = try await self.client.deleteSession(
                    origin: creds.origin,
                    token: creds.token,
                    sessionID: sessionID
                )
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.conversationStore.resetSession(sessionID)
                if self.viewingSessionID == sessionID,
                   self.navigationGeneration == generation
                {
                    self.startNewThread()
                } else {
                    await self.refreshSessions()
                }
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.handleRemoteCommandError(error, deviceID: creds.deviceID)
                await self.refreshSessions()
            } catch {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.refreshSessions()
            }
        }
    }

    // MARK: - Conversation Actions

    private var viewedSnapshot: RemoteDesktopSnapshot? {
        guard let id = viewingSessionID, latestSnapshot?.activeSession?.sessionId == id else { return nil }
        return latestSnapshot
    }

    var isReadOnly: Bool {
        viewedSnapshot?.activeSession?.readOnly == true || viewedSnapshot?.subagentViewer != nil
    }

    var canSubmit: Bool {
        guard !isReadOnly, !commandInFlight, let snapshot = latestSnapshot,
              viewingSessionID == nil || viewedSnapshot != nil,
              viewedSnapshot?.conversation.pendingQuestions == nil,
              viewedSnapshot?.conversation.pendingToolApproval == nil
        else { return false }
        return snapshot.config.activeApiKeyConfigured == true && snapshot.runtimeReady != false
    }

    var canFork: Bool {
        guard let snapshot = viewedSnapshot else { return false }
        return !isReadOnly && !commandInFlight && !snapshot.conversation.messages.isEmpty
            && !snapshot.conversation.isBusy && !conversationStore.isStreaming(for: viewingSessionID)
            && snapshot.conversation.pendingToolApproval == nil && snapshot.conversation.pendingQuestions == nil
    }

    func forkThread() async {
        guard canFork, let creds = activeCredentials, let sessionID = viewingSessionID else { return }
        let generation = navigationGeneration
        commandGeneration = generation
        defer { if commandGeneration == generation { commandGeneration = nil } }
        do {
            let snapshot = try await client.forkSession(
                origin: creds.origin, token: creds.token, sessionID: sessionID
            )
            guard activeConnectionDeviceID == creds.deviceID, generation == navigationGeneration,
                  let forkID = snapshot.activeSession?.sessionId, forkID != sessionID
            else { return }
            navigationGeneration &+= 1
            applySnapshot(snapshot, expectedSessionID: forkID)
            await refreshSessions()
        } catch {
            guard !Task.isCancelled, activeConnectionDeviceID == creds.deviceID, generation == navigationGeneration else { return }
            if let remoteError = error as? SpiritRemoteError {
                handleRemoteCommandError(remoteError, deviceID: creds.deviceID)
            }
            showForkError = true
        }
    }

    var directMedia: GeneratedMediaKind? {
        viewedSnapshot?.directMedia(providers: cachedProviderInstances ?? [])
    }

    private final class CachedMedia {
        let media: RemoteMediaData
        init(_ media: RemoteMediaData) { self.media = media }
    }

    @ObservationIgnored private let mediaCache: NSCache<NSString, CachedMedia> = {
        let cache = NSCache<NSString, CachedMedia>()
        cache.totalCostLimit = 64 * 1024 * 1024
        return cache
    }()

    func generatedMedia(kind: GeneratedMediaKind, reference: String) async throws -> RemoteMediaData {
        guard let creds = activeCredentials else { throw SpiritRemoteError.invalidResponse }
        let key = "\(creds.deviceID):\(kind.rawValue):\(reference)" as NSString
        if let cached = mediaCache.object(forKey: key) { return cached.media }
        let media = try await client.generatedMedia(
            origin: creds.origin, token: creds.token, kind: kind, reference: reference
        )
        try Task.checkCancellation()
        guard activeConnectionDeviceID == creds.deviceID else { throw CancellationError() }
        mediaCache.setObject(CachedMedia(media), forKey: key, cost: media.data.count)
        return media
    }

    // MARK: - Composer Predictions

    // Register during a turn so the daemon can sample as soon as it settles.
    // A cached result is only visible once both local and remote work are idle.
    var predictionSessionID: String? {
        guard !commandInFlight, let sessionID = viewingSessionID, conversationStore.draft(for: sessionID).isEmpty,
              latestSnapshot?.allowsComposerPredictions(for: sessionID, providers: cachedProviderInstances ?? []) == true
        else { return nil }
        return sessionID
    }

    var composerPrediction: RemoteComposerPrediction? {
        guard let sessionID = predictionSessionID, !conversationStore.isStreaming(for: sessionID),
              let conversation = latestSnapshot?.conversation, !conversation.isBusy
        else { return nil }
        return conversation.composerPrediction
    }

    func updatePredictionInterest(sessionID: String?) {
        guard sessionID != predictionInterest?.sessionID else { return }
        predictionInterest = nil
        guard let sessionID, sessionID == viewingSessionID, let creds = activeCredentials else { return }
        predictionInterest = ComposerPredictionInterest(
            sessionID: sessionID, client: client, origin: creds.origin, token: creds.token
        )
    }

    func setComposerPredictions(_ enabled: Bool) async throws {
        guard let creds = activeCredentials else { throw SpiritRemoteError.invalidResponse }
        let response = try await client.setComposerPredictions(
            origin: creds.origin, token: creds.token, enabled: enabled
        )
        guard activeConnectionDeviceID == creds.deviceID else { return }
        guard response.config.composerPredictions == enabled else { throw SpiritRemoteError.invalidResponse }
        // The config response can describe the host's foreground session.
        await requestCoalescedPoll()
    }

    // MARK: - Conversation Commands

    @discardableResult
    func sendMessage(_ rawText: String) -> UUID? {
        let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canSubmit, !trimmed.isEmpty, let creds = activeCredentials else { return nil }

        let targetSessionID = viewingSessionID
        if targetSessionID == nil {
            navigationGeneration &+= 1
            isResettingThread = false
        }
        let generation = navigationGeneration
        guard let optimisticID = conversationStore.appendOptimisticUserMessage(trimmed, in: targetSessionID) else {
            return nil
        }

        Task { [weak self] in
            guard let self else { return }
            do {
                let snapshot = try await self.client.submitUserTurn(
                    origin: creds.origin,
                    token: creds.token,
                    text: trimmed,
                    sessionID: targetSessionID
                )
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                let resolvedSessionID = snapshot.activeSession?.sessionId ?? targetSessionID
                if targetSessionID != resolvedSessionID {
                    if let resolvedSessionID {
                        self.conversationStore.migratePendingOptimisticBubbles(
                            from: targetSessionID,
                            to: resolvedSessionID
                        )
                    } else {
                        self.conversationStore.resetSession(targetSessionID)
                    }
                }
                if self.navigationGeneration == generation,
                   self.viewingSessionID == targetSessionID
                {
                    self.viewingSessionID = resolvedSessionID
                    self.threadStore.selectThread(resolvedSessionID)
                    self.applySnapshot(snapshot, expectedSessionID: resolvedSessionID)
                } else {
                    self.conversationStore.applySnapshot(snapshot)
                }
                await self.refreshSessions()
            } catch is CancellationError {
                if self.activeConnectionDeviceID == creds.deviceID {
                    self.conversationStore.rollbackOptimisticUserMessage(id: optimisticID, in: targetSessionID)
                }
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.conversationStore.rollbackOptimisticUserMessage(id: optimisticID, in: targetSessionID)
                self.handleRemoteCommandError(error, deviceID: creds.deviceID)
                if case .unauthorized = error {
                    return
                }
                if case .networkError = error {
                    return
                }
                if self.navigationGeneration == generation,
                   self.viewingSessionID == targetSessionID
                {
                    await self.requestCoalescedPoll()
                }
            } catch {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.conversationStore.rollbackOptimisticUserMessage(id: optimisticID, in: targetSessionID)
                if self.navigationGeneration == generation,
                   self.viewingSessionID == targetSessionID
                {
                    await self.requestCoalescedPoll()
                }
            }
        }
        return optimisticID
    }

    func abortCurrentTurn() {
        guard let creds = activeCredentials else { return }
        let targetSessionID = viewingSessionID
        Task { [weak self] in
            guard let self else { return }
            do {
                _ = try await self.client.abortConversation(
                    origin: creds.origin,
                    token: creds.token,
                    sessionID: targetSessionID
                )
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.requestCoalescedPoll()
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.handleRemoteCommandError(error, deviceID: creds.deviceID)
            } catch {}
        }
    }

    func resolveApproval(_ decision: ApprovalDecision) {
        guard let creds = activeCredentials else { return }
        let targetSessionID = viewingSessionID
        let requestID = conversationStore.pendingApproval(for: targetSessionID)?.requestID
        let payload: RemoteApprovalDecisionPayload = switch decision {
        case .allow: .allow(rememberConfig: false)
        case .alwaysAllow: .allow(rememberConfig: true)
        case .deny: .deny()
        case .guidance(let message): .guidance(message)
        }
        conversationStore.clearPendingApproval(for: targetSessionID)

        Task { [weak self] in
            guard let self else { return }
            do {
                _ = try await self.client.replyPendingApproval(
                    origin: creds.origin,
                    token: creds.token,
                    requestID: requestID,
                    sessionID: targetSessionID,
                    decision: payload
                )
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.requestCoalescedPoll()
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.handleRemoteCommandError(error, deviceID: creds.deviceID)
                await self.requestCoalescedPoll()
            } catch {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.requestCoalescedPoll()
            }
        }
    }

    func submitQuestions(_ answers: [RemoteAskQuestionsAnswerPayload]) {
        guard let creds = activeCredentials else { return }
        let targetSessionID = viewingSessionID
        let requestID = conversationStore.pendingQuestions(for: targetSessionID)?.requestID
        conversationStore.clearPendingQuestions(for: targetSessionID)

        Task { [weak self] in
            guard let self else { return }
            do {
                _ = try await self.client.replyPendingQuestions(
                    origin: creds.origin,
                    token: creds.token,
                    requestID: requestID,
                    sessionID: targetSessionID,
                    result: .answered(answers)
                )
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.requestCoalescedPoll()
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.handleRemoteCommandError(error, deviceID: creds.deviceID)
                await self.requestCoalescedPoll()
            } catch {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.requestCoalescedPoll()
            }
        }
    }

    func skipQuestions() {
        guard let creds = activeCredentials else { return }
        let targetSessionID = viewingSessionID
        let requestID = conversationStore.pendingQuestions(for: targetSessionID)?.requestID
        conversationStore.clearPendingQuestions(for: targetSessionID)

        Task { [weak self] in
            guard let self else { return }
            do {
                _ = try await self.client.replyPendingQuestions(
                    origin: creds.origin,
                    token: creds.token,
                    requestID: requestID,
                    sessionID: targetSessionID,
                    result: .skipped()
                )
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.requestCoalescedPoll()
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                self.handleRemoteCommandError(error, deviceID: creds.deviceID)
                await self.requestCoalescedPoll()
            } catch {
                guard self.activeConnectionDeviceID == creds.deviceID else { return }
                await self.requestCoalescedPoll()
            }
        }
    }

    var canSwitchModel: Bool {
        !commandInFlight && !isReadOnly && viewedSnapshot?.conversation.isBusy == false
            && viewedSnapshot?.conversation.pendingQuestions == nil && viewedSnapshot?.conversation.pendingToolApproval == nil
            && !conversationStore.isStreaming(for: viewingSessionID)
    }

    func selectModel(_ option: ModelOption) {
        guard canSwitchModel, let creds = activeCredentials, let targetSessionID = viewingSessionID,
              let provider = cachedProviderInstances?.first(where: { $0.id == option.providerID }),
              provider.canSelectModels, let model = provider.models?.first(where: { $0.name == option.modelName }),
              provider.supportsConversation(model)
        else { return }
        let generation = navigationGeneration
        commandGeneration = generation

        Task { [weak self] in
            guard let self else { return }
            defer { if self.commandGeneration == generation { self.commandGeneration = nil } }
            do {
                let snapshot = try await self.client.switchSessionModel(
                    origin: creds.origin,
                    token: creds.token,
                    sessionID: targetSessionID,
                    modelRef: RemoteModelRef(providerId: option.providerID, name: option.modelName)
                )
                guard self.activeConnectionDeviceID == creds.deviceID, self.navigationGeneration == generation else { return }
                if snapshot.activeSession?.sessionId == targetSessionID {
                    self.applySnapshot(snapshot, expectedSessionID: targetSessionID)
                }
                await self.requestCoalescedPoll()
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == creds.deviceID, self.navigationGeneration == generation else { return }
                self.handleRemoteCommandError(error, deviceID: creds.deviceID)
                await self.requestCoalescedPoll()
            } catch {
                guard self.activeConnectionDeviceID == creds.deviceID, self.navigationGeneration == generation else { return }
                await self.requestCoalescedPoll()
            }
        }
    }

    // MARK: - Error Handling

    private func handleRemoteCommandError(_ error: SpiritRemoteError, deviceID: UUID) {
        switch error {
        case .unauthorized:
            deviceStore.setStatus(.unauthorized, for: deviceID)
        case .networkError:
            deviceStore.setStatus(.offline, for: deviceID)
        case .httpError, .approvalRequired, .invalidResponse:
            break
        }
    }
}
