import Foundation
import Testing
@testable import Spirit

@Test("App UI strings are localized for all 10 Spirit locales")
func appStringsLocalizedForAllSupportedLocales() throws {
    let expectedLocalizations = [
        "en",
        "zh-Hans",
        "zh-Hant",
        "ja",
        "ko",
        "de",
        "fr",
        "es",
        "pt-BR",
        "ru",
    ]
    let keys = [
        "pairing.scan_pairing_code",
        "pairing.skip",
    ]

    for localization in expectedLocalizations {
        let path = try #require(
            Bundle.main.path(forResource: localization, ofType: "lproj"),
            "Missing .lproj bundle for \(localization)"
        )
        let bundle = try #require(Bundle(path: path))
        for key in keys {
            let value = bundle.localizedString(forKey: key, value: "__MISSING__", table: nil)
            #expect(value != "__MISSING__" && value != key, "Missing translation for \(key) in \(localization)")
        }
    }
}
