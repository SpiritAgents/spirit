import Foundation

/// Parsed payload from a Spirit Remote Control pairing QR code (`<origin>/?token=<token>`).
public struct RemoteControlPairing: Equatable, Hashable, Sendable {
    public let origin: URL
    public let token: String

    public init(origin: URL, token: String) {
        self.origin = origin
        self.token = token
    }

    public static func parse(urlString: String) throws -> RemoteControlPairing {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed) else {
            throw RemoteControlPairingError.invalidURL
        }
        return try parse(url: url)
    }

    public static func parse(url: URL) throws -> RemoteControlPairing {
        guard
            let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
            let scheme = components.scheme?.lowercased(),
            scheme == "http" || scheme == "https",
            let host = components.host,
            !host.isEmpty,
            components.user == nil,
            components.password == nil
        else {
            throw RemoteControlPairingError.invalidOrigin
        }

        guard
            let token = components.queryItems?
                .first(where: { $0.name == "token" })?
                .value?
                .trimmingCharacters(in: .whitespacesAndNewlines),
            !token.isEmpty
        else {
            throw RemoteControlPairingError.missingToken
        }

        var originComponents = URLComponents()
        originComponents.scheme = scheme
        originComponents.host = host
        originComponents.port = components.port
        guard let origin = originComponents.url else {
            throw RemoteControlPairingError.invalidOrigin
        }

        return RemoteControlPairing(origin: origin, token: token)
    }
}

public enum RemoteControlPairingError: Error, Equatable, Sendable {
    case invalidURL
    case invalidOrigin
    case missingToken
}
