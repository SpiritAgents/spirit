import Foundation

/// Parsed Spirit Remote Control pairing payload matching `buildRemoteControlUrl(origin, token)`
/// and `createRemoteControlToken()` in `packages/remote-control/src/devices.ts`.
struct SpiritPairingCode: Equatable, Hashable, Sendable {
    let origin: URL
    let token: String
}

enum SpiritPairingCodeParser {
    /// `randomBytes(32).toString("base64url")` is always 43 unpadded base64url ASCII characters.
    private static let expectedTokenLength = 43

    static func parse(_ rawValue: String) -> SpiritPairingCode? {
        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let components = URLComponents(string: trimmed),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = components.host,
              !host.isEmpty,
              components.user == nil,
              components.password == nil,
              components.path.isEmpty || components.path == "/",
              components.fragment == nil,
              let queryItems = components.queryItems,
              queryItems.count == 1,
              queryItems[0].name == "token",
              let token = queryItems[0].value,
              isValidBase64URLToken(token)
        else {
            return nil
        }

        var originComponents = URLComponents()
        originComponents.scheme = scheme
        originComponents.host = host
        originComponents.port = components.port
        originComponents.path = "/"
        guard let origin = originComponents.url else {
            return nil
        }

        return SpiritPairingCode(origin: origin, token: token)
    }

    private static func isValidBase64URLToken(_ token: String) -> Bool {
        guard token.utf8.count == expectedTokenLength else { return false }
        return token.utf8.allSatisfy { byte in
            (byte >= 0x41 && byte <= 0x5A) // A-Z
                || (byte >= 0x61 && byte <= 0x7A) // a-z
                || (byte >= 0x30 && byte <= 0x39) // 0-9
                || byte == 0x2D // -
                || byte == 0x5F // _
        }
    }
}
