import Foundation
import Security

struct PersistedDeviceRecord: Codable, Identifiable, Equatable, Sendable {
    let id: UUID
    var name: String
    let originURLString: String
    let kindRawValue: String

    var origin: URL? {
        URL(string: originURLString)
    }
}

struct PersistedDeviceRegistry: Codable, Equatable, Sendable {
    var devices: [PersistedDeviceRecord]
    var selectedDeviceID: UUID?
}

protocol DeviceCredentialStoring: Sendable {
    func loadRegistry() -> PersistedDeviceRegistry
    func saveRegistry(_ registry: PersistedDeviceRegistry) throws
    func loadToken(for deviceID: UUID) -> String?
    func saveToken(_ token: String, for deviceID: UUID) throws
    func deleteToken(for deviceID: UUID)
}

final class KeychainDeviceCredentialStore: DeviceCredentialStoring, @unchecked Sendable {
    private let serviceName: String
    private let registryURL: URL

    init(
        serviceName: String = "dev.spirit.ios.remote-control",
        registryURL: URL? = nil
    ) {
        self.serviceName = serviceName
        if let registryURL {
            self.registryURL = registryURL
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            self.registryURL = appSupport
                .appendingPathComponent("Spirit", isDirectory: true)
                .appendingPathComponent("paired-devices.json")
        }
    }

    func loadRegistry() -> PersistedDeviceRegistry {
        guard let data = try? Data(contentsOf: registryURL),
              let decoded = try? JSONDecoder().decode(PersistedDeviceRegistry.self, from: data)
        else {
            return PersistedDeviceRegistry(devices: [], selectedDeviceID: nil)
        }
        return decoded
    }

    func saveRegistry(_ registry: PersistedDeviceRegistry) throws {
        let dir = registryURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(registry)
        try data.write(to: registryURL, options: [.atomic])
    }

    func loadToken(for deviceID: UUID) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: serviceName,
            kSecAttrAccount as String: deviceID.uuidString,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess,
              let data = result as? Data,
              let token = String(data: data, encoding: .utf8),
              !token.isEmpty
        else {
            return nil
        }
        return token
    }

    func saveToken(_ token: String, for deviceID: UUID) throws {
        let data = Data(token.utf8)
        let baseQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: serviceName,
            kSecAttrAccount as String: deviceID.uuidString,
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]

        let updateStatus = SecItemUpdate(baseQuery as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecItemNotFound {
            var addQuery = baseQuery
            for (k, v) in attributes {
                addQuery[k] = v
            }
            let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
            guard addStatus == errSecSuccess else {
                throw KeychainStoreError.osStatus(addStatus)
            }
        } else if updateStatus != errSecSuccess {
            throw KeychainStoreError.osStatus(updateStatus)
        }
    }

    func deleteToken(for deviceID: UUID) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: serviceName,
            kSecAttrAccount as String: deviceID.uuidString,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

enum KeychainStoreError: Error, Equatable {
    case osStatus(OSStatus)
}

final class InMemoryDeviceCredentialStore: DeviceCredentialStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var registry: PersistedDeviceRegistry
    private var tokens: [UUID: String]

    init(
        registry: PersistedDeviceRegistry = PersistedDeviceRegistry(devices: [], selectedDeviceID: nil),
        tokens: [UUID: String] = [:]
    ) {
        self.registry = registry
        self.tokens = tokens
    }

    func loadRegistry() -> PersistedDeviceRegistry {
        lock.withLock { registry }
    }

    func saveRegistry(_ registry: PersistedDeviceRegistry) throws {
        lock.withLock { self.registry = registry }
    }

    func loadToken(for deviceID: UUID) -> String? {
        lock.withLock { tokens[deviceID] }
    }

    func saveToken(_ token: String, for deviceID: UUID) throws {
        lock.withLock { tokens[deviceID] = token }
    }

    func deleteToken(for deviceID: UUID) {
        lock.withLock { _ = tokens.removeValue(forKey: deviceID) }
    }
}
