import Foundation
import Testing
@testable import SpiritCore

@Test("Parses valid Remote Control pairing QR URL")
func parsesValidPairingURL() throws {
    let pairing = try RemoteControlPairing.parse(
        urlString: "http://192.168.1.24:7788/?token=abc123_XYZ-token"
    )
    #expect(pairing.origin.absoluteString == "http://192.168.1.24:7788")
    #expect(pairing.token == "abc123_XYZ-token")
}

@Test("Rejects non-HTTP schemes")
func rejectsUnsupportedScheme() {
    #expect(throws: RemoteControlPairingError.invalidOrigin) {
        try RemoteControlPairing.parse(urlString: "ws://192.168.1.24:7788/?token=abc")
    }
}

@Test("Rejects pairing URL without token")
func rejectsMissingToken() {
    #expect(throws: RemoteControlPairingError.missingToken) {
        try RemoteControlPairing.parse(urlString: "https://host.example.com/")
    }
}
