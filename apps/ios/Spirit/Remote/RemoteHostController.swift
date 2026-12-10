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

    private(set) var pairingState: PairingAttemptState = .idle
    private(set) var latestSnapshot: RemoteDesktopSnapshot?

    @ObservationIgnored private var pairingTask: Task<ManagedDevice?, Never>?
    @ObservationIgnored private var connectionTask: Task<Void, Never>?
    @ObservationIgnored private var eventStreamTask: Task<Void, Never>?
    @ObservationIgnored private var activeConnectionDeviceID: UUID?

    @ObservationIgnored private let approvalPollInterval: Duration
    @ObservationIgnored private let reconnectDelay: Duration

    init(
        client: SpiritRemoteClient = SpiritRemoteClient(),
        deviceStore: DeviceStore? = nil,
        approvalPollInterval: Duration = .seconds(1),
        reconnectDelay: Duration = .seconds(2)
    ) {
        self.client = client
        self.deviceStore = deviceStore ?? DeviceStore()
        self.approvalPollInterval = approvalPollInterval
        self.reconnectDelay = reconnectDelay
    }

    var currentLocaleIdentifier: String {
        Bundle.main.preferredLocalizations.first ?? Locale.current.identifier
    }

    // MARK: - Pairing Handshake

    @discardableResult
    func startPairing(with code: SpiritPairingCode) async -> ManagedDevice? {
        pairingTask?.cancel()
        pairingState = .connecting

        let task = Task<ManagedDevice?, Never> { [weak self] in
            guard let self else { return nil }
            return await self.runPairingLoop(with: code)
        }
        pairingTask = task
        let result = await task.value
        if pairingTask == task {
            pairingTask = nil
        }
        return result
    }

    func cancelPairing() {
        pairingTask?.cancel()
        pairingTask = nil
        pairingState = .idle
    }

    private func runPairingLoop(with code: SpiritPairingCode) async -> ManagedDevice? {
        while !Task.isCancelled {
            do {
                let snapshot = try await client.bootstrap(
                    origin: code.origin,
                    token: code.token,
                    locale: currentLocaleIdentifier,
                    isolateSession: true
                )
                guard !Task.isCancelled else { return nil }

                let device = try deviceStore.savePairedDevice(from: code)
                latestSnapshot = snapshot
                pairingState = .idle
                startEventStream(for: device.id, origin: code.origin, token: code.token)
                return device
            } catch is CancellationError {
                pairingState = .idle
                return nil
            } catch let error as SpiritRemoteError {
                switch error {
                case .approvalRequired(let pairingID):
                    pairingState = .waitingApproval(pairingID: pairingID)
                    do {
                        try await Task.sleep(for: approvalPollInterval)
                    } catch {
                        pairingState = .idle
                        return nil
                    }
                case .unauthorized:
                    pairingState = .failed(message: String(localized: "pairing.error.rejected"))
                    return nil
                case .httpError(_, _, let message):
                    pairingState = .failed(message: message)
                    return nil
                case .networkError:
                    pairingState = .failed(message: String(localized: "pairing.error.unreachable"))
                    return nil
                case .invalidResponse:
                    pairingState = .failed(message: String(localized: "pairing.error.unreachable"))
                    return nil
                }
            } catch {
                pairingState = .failed(message: error.localizedDescription)
                return nil
            }
        }
        pairingState = .idle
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
        if changed || deviceStore.selectedDevice?.status != .online {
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
            connectActiveDeviceIfNeeded()
        case .background:
            eventStreamTask?.cancel()
            eventStreamTask = nil
        default:
            break
        }
    }

    func probeAllDevicesHealth() async {
        let targets: [(id: UUID, origin: URL?, token: String?)] = deviceStore.devices.map { device in
            (device.id, device.origin, deviceStore.token(for: device.id))
        }

        await withTaskGroup(of: (UUID, DeviceConnectionStatus).self) { group in
            for target in targets {
                group.addTask { [client] in
                    guard let origin = target.origin, let token = target.token else {
                        return (target.id, .unauthorized)
                    }
                    do {
                        let ok = try await client.checkHealth(origin: origin, token: token)
                        return (target.id, ok ? .online : .offline)
                    } catch let error as SpiritRemoteError {
                        if case .unauthorized = error {
                            return (target.id, .unauthorized)
                        }
                        return (target.id, .offline)
                    } catch {
                        return (target.id, .offline)
                    }
                }
            }

            for await (deviceID, status) in group {
                deviceStore.setStatus(status, for: deviceID)
            }
        }
    }

    func disconnectActiveDevice() {
        connectionTask?.cancel()
        connectionTask = nil
        eventStreamTask?.cancel()
        eventStreamTask = nil
        activeConnectionDeviceID = nil
        latestSnapshot = nil
    }

    private func connect(deviceID: UUID) {
        connectionTask?.cancel()
        eventStreamTask?.cancel()
        eventStreamTask = nil
        activeConnectionDeviceID = deviceID

        guard let device = deviceStore.devices.first(where: { $0.id == deviceID }),
              let origin = device.origin,
              let token = deviceStore.token(for: deviceID)
        else {
            deviceStore.setStatus(.unauthorized, for: deviceID)
            return
        }

        deviceStore.setStatus(.connecting, for: deviceID)
        connectionTask = Task { [weak self] in
            guard let self else { return }
            do {
                let snapshot = try await self.client.bootstrap(
                    origin: origin,
                    token: token,
                    locale: self.currentLocaleIdentifier,
                    isolateSession: true
                )
                guard !Task.isCancelled, self.activeConnectionDeviceID == deviceID else { return }
                self.latestSnapshot = snapshot
                self.deviceStore.setStatus(.online, for: deviceID)
                self.startEventStream(for: deviceID, origin: origin, token: token)
            } catch is CancellationError {
                return
            } catch let error as SpiritRemoteError {
                guard self.activeConnectionDeviceID == deviceID else { return }
                if case .unauthorized = error {
                    self.deviceStore.setStatus(.unauthorized, for: deviceID)
                } else {
                    self.deviceStore.setStatus(.offline, for: deviceID)
                }
            } catch {
                guard self.activeConnectionDeviceID == deviceID else { return }
                self.deviceStore.setStatus(.offline, for: deviceID)
            }
        }
    }

    private func startEventStream(for deviceID: UUID, origin: URL, token: String) {
        eventStreamTask?.cancel()
        activeConnectionDeviceID = deviceID
        eventStreamTask = Task { [weak self] in
            guard let self else { return }
            while !Task.isCancelled, self.activeConnectionDeviceID == deviceID {
                do {
                    self.deviceStore.setStatus(.online, for: deviceID)
                    for try await _ in self.client.openEventStream(origin: origin, token: token) {
                        if Task.isCancelled || self.activeConnectionDeviceID != deviceID {
                            return
                        }
                    }
                    // Stream ended cleanly (server closed); try reconnecting.
                    if Task.isCancelled || self.activeConnectionDeviceID != deviceID {
                        return
                    }
                    self.deviceStore.setStatus(.offline, for: deviceID)
                    try? await Task.sleep(for: self.reconnectDelay)
                } catch is CancellationError {
                    return
                } catch let error as SpiritRemoteError {
                    guard self.activeConnectionDeviceID == deviceID else { return }
                    if case .unauthorized = error {
                        self.deviceStore.setStatus(.unauthorized, for: deviceID)
                        return
                    }
                    self.deviceStore.setStatus(.offline, for: deviceID)
                    try? await Task.sleep(for: self.reconnectDelay)
                } catch {
                    guard self.activeConnectionDeviceID == deviceID else { return }
                    self.deviceStore.setStatus(.offline, for: deviceID)
                    try? await Task.sleep(for: self.reconnectDelay)
                }
            }
        }
    }
}
