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

    var titleKey: String.LocalizationValue {
        switch self {
        case .online:
            "settings.device.online"
        case .offline:
            "settings.device.offline"
        }
    }
}

struct ManagedDevice: Identifiable, Equatable, Sendable {
    let id: UUID
    let name: String
    let kind: DeviceKind
    let status: DeviceConnectionStatus

    init(
        id: UUID = UUID(),
        name: String,
        kind: DeviceKind,
        status: DeviceConnectionStatus = .online
    ) {
        self.id = id
        self.name = name
        self.kind = kind
        self.status = status
    }
}

@Observable
@MainActor
final class DeviceStore {
    var devices: [ManagedDevice]
    var selectedDeviceID: UUID?

    init(devices: [ManagedDevice], selectedDeviceID: UUID? = nil) {
        self.devices = devices
        if let selectedDeviceID, devices.contains(where: { $0.id == selectedDeviceID }) {
            self.selectedDeviceID = selectedDeviceID
        } else {
            self.selectedDeviceID = devices.first?.id
        }
    }

    var selectedDevice: ManagedDevice? {
        if let selectedDeviceID,
           let matched = devices.first(where: { $0.id == selectedDeviceID })
        {
            return matched
        }
        return devices.first
    }

    func selectDevice(_ id: UUID) {
        guard devices.contains(where: { $0.id == id }) else { return }
        selectedDeviceID = id
    }

    @discardableResult
    func addDevice(from pairingCode: SpiritPairingCode) -> ManagedDevice {
        let baseName = Self.displayName(for: pairingCode.origin)
        let existingNames = Set(devices.map(\.name))
        let uniqueName = Self.uniqueDisplayName(startingWith: baseName, existingNames: existingNames)
        let device = ManagedDevice(name: uniqueName, kind: .laptop, status: .online)
        devices.append(device)
        selectedDeviceID = device.id
        return device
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

    static func previewSample() -> DeviceStore {
        let primary = ManagedDevice(
            id: UUID(uuidString: "11111111-1111-1111-1111-111111111101")!,
            name: "MacBook Pro",
            kind: .laptop,
            status: .online
        )
        let studio = ManagedDevice(
            id: UUID(uuidString: "11111111-1111-1111-1111-111111111102")!,
            name: "Mac Studio",
            kind: .desktop,
            status: .online
        )
        let mini = ManagedDevice(
            id: UUID(uuidString: "11111111-1111-1111-1111-111111111103")!,
            name: "Mac mini",
            kind: .macMini,
            status: .online
        )
        return DeviceStore(devices: [primary, studio, mini], selectedDeviceID: primary.id)
    }
}
