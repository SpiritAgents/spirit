import Foundation
import Observation

enum DeviceKind: String, Sendable, Equatable, CaseIterable {
    case laptop
    case desktop
    case macMini

    var systemImage: String {
        switch self {
        case .laptop:
            "laptopcomputer"
        case .desktop:
            "desktopcomputer"
        case .macMini:
            "macmini"
        }
    }
}

enum DeviceConnectionStatus: String, Sendable, Equatable {
    case online
    case offline
    case connecting
    case unauthorized

    var titleKey: String.LocalizationValue {
        switch self {
        case .online:
            "settings.device.online"
        case .offline:
            "settings.device.offline"
        case .connecting:
            "settings.device.connecting"
        case .unauthorized:
            "settings.device.unauthorized"
        }
    }
}

struct ManagedDevice: Identifiable, Equatable, Sendable {
    let id: UUID
    var name: String
    let origin: URL?
    let kind: DeviceKind
    var status: DeviceConnectionStatus

    init(
        id: UUID = UUID(),
        name: String,
        origin: URL? = nil,
        kind: DeviceKind = .laptop,
        status: DeviceConnectionStatus = .offline
    ) {
        self.id = id
        self.name = name
        self.origin = origin
        self.kind = kind
        self.status = status
    }
}

@Observable
@MainActor
final class DeviceStore {
    private(set) var devices: [ManagedDevice]
    var selectedDeviceID: UUID?

    @ObservationIgnored private let credentialStore: DeviceCredentialStoring

    init(credentialStore: DeviceCredentialStoring = KeychainDeviceCredentialStore()) {
        self.credentialStore = credentialStore
        let registry = credentialStore.loadRegistry()
        self.devices = registry.devices.map { record in
            let hasToken = credentialStore.loadToken(for: record.id) != nil
            return ManagedDevice(
                id: record.id,
                name: record.name,
                origin: record.origin,
                kind: DeviceKind(rawValue: record.kindRawValue) ?? .laptop,
                status: hasToken ? .offline : .unauthorized
            )
        }
        if let savedID = registry.selectedDeviceID,
           self.devices.contains(where: { $0.id == savedID })
        {
            self.selectedDeviceID = savedID
        } else {
            self.selectedDeviceID = self.devices.first?.id
        }
    }

    init(
        devices: [ManagedDevice],
        selectedDeviceID: UUID? = nil,
        credentialStore: DeviceCredentialStoring = InMemoryDeviceCredentialStore()
    ) {
        self.credentialStore = credentialStore
        self.devices = devices
        if let selectedDeviceID, devices.contains(where: { $0.id == selectedDeviceID }) {
            self.selectedDeviceID = selectedDeviceID
        } else {
            self.selectedDeviceID = devices.first?.id
        }
    }

    var hasPairedDevices: Bool {
        !devices.isEmpty
    }

    var selectedDevice: ManagedDevice? {
        if let selectedDeviceID,
           let matched = devices.first(where: { $0.id == selectedDeviceID })
        {
            return matched
        }
        return devices.first
    }

    func token(for deviceID: UUID) -> String? {
        credentialStore.loadToken(for: deviceID)
    }

    func selectDevice(_ id: UUID) {
        guard devices.contains(where: { $0.id == id }) else { return }
        selectedDeviceID = id
        persistRegistry()
    }

    func setStatus(_ status: DeviceConnectionStatus, for deviceID: UUID) {
        guard let index = devices.firstIndex(where: { $0.id == deviceID }) else { return }
        if devices[index].status != status {
            devices[index].status = status
        }
    }

    @discardableResult
    func savePairedDevice(from pairingCode: SpiritPairingCode) throws -> ManagedDevice {
        let normalizedOrigin = Self.normalizedOriginString(pairingCode.origin)
        if let existingIndex = devices.firstIndex(where: {
            $0.origin.map(Self.normalizedOriginString) == normalizedOrigin
        }) {
            let existingID = devices[existingIndex].id
            try credentialStore.saveToken(pairingCode.token, for: existingID)
            devices[existingIndex].status = .online
            selectedDeviceID = existingID
            persistRegistry()
            return devices[existingIndex]
        }

        let baseName = Self.displayName(for: pairingCode.origin)
        let existingNames = Set(devices.map(\.name))
        let uniqueName = Self.uniqueDisplayName(startingWith: baseName, existingNames: existingNames)
        let device = ManagedDevice(
            name: uniqueName,
            origin: pairingCode.origin,
            kind: .laptop,
            status: .online
        )
        try credentialStore.saveToken(pairingCode.token, for: device.id)
        devices.append(device)
        selectedDeviceID = device.id
        persistRegistry()
        return device
    }

    func removeDevice(_ id: UUID) {
        guard devices.contains(where: { $0.id == id }) else { return }
        credentialStore.deleteToken(for: id)
        devices.removeAll { $0.id == id }
        if selectedDeviceID == id {
            selectedDeviceID = devices.first?.id
        }
        persistRegistry()
    }

    private func persistRegistry() {
        let records = devices.map { device in
            PersistedDeviceRecord(
                id: device.id,
                name: device.name,
                originURLString: device.origin?.absoluteString ?? "",
                kindRawValue: device.kind.rawValue
            )
        }
        try? credentialStore.saveRegistry(
            PersistedDeviceRegistry(devices: records, selectedDeviceID: selectedDeviceID)
        )
    }

    private static func normalizedOriginString(_ url: URL) -> String {
        var normalized = url.absoluteString.lowercased()
        while normalized.hasSuffix("/") {
            normalized.removeLast()
        }
        return normalized
    }

    private static func displayName(for origin: URL) -> String {
        guard let rawHost = origin.host?.trimmingCharacters(in: .whitespacesAndNewlines),
              !rawHost.isEmpty
        else {
            return "Spirit Host"
        }

        if rawHost.lowercased().hasSuffix(".local") {
            let trimmed = String(rawHost.dropLast(".local".count))
                .replacingOccurrences(of: "-", with: " ")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                return trimmed
            }
        }
        return rawHost
    }

    private static func uniqueDisplayName(startingWith baseName: String, existingNames: Set<String>) -> String {
        guard existingNames.contains(baseName) else { return baseName }
        var suffix = 2
        while existingNames.contains("\(baseName) (\(suffix))") {
            suffix += 1
        }
        return "\(baseName) (\(suffix))"
    }
}
