import Foundation
import SpiritCore
import SwiftUI
import Testing
import UIKit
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
        "common.cancel",
        "common.delete",
        "common.save",
        "common.search",
        "pairing.scan_pairing_code",
        "pairing.skip",
        "conversation.toggle_sidebar",
        "composer.placeholder_empty_session",
        "composer.add",
        "composer.send",
        "composer.abort",
        "sidebar.pinned",
        "sidebar.pin_thread",
        "sidebar.unpin_thread",
        "sidebar.rename_thread",
        "sidebar.no_workspace",
        "sidebar.new_thread",
        "settings.title",
        "settings.general",
        "settings.general.language",
        "settings.appearance",
        "settings.appearance.system",
        "settings.appearance.light",
        "settings.appearance.dark",
        "settings.notifications",
        "settings.models",
        "settings.agents",
        "settings.skills",
        "settings.rules",
        "settings.mcps",
        "settings.hooks",
        "settings.developer",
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

@Test("ThreadListStore groups pinned, workspace, and no-workspace threads and handles mutations")
@MainActor
func threadListStoreGroupingAndActions() {
    let t1 = ThreadItem(title: "Alpha", workspaceName: "Spirit", modifiedAt: Date(timeIntervalSince1970: 300))
    let t2 = ThreadItem(title: "Beta", workspaceName: "Spirit", modifiedAt: Date(timeIntervalSince1970: 200))
    let t3 = ThreadItem(title: "Scratchpad", workspaceName: nil, modifiedAt: Date(timeIntervalSince1970: 100))
    let store = ThreadListStore(threads: [t1, t2, t3], selectedThreadID: t1.id)

    #expect(store.pinnedThreads.isEmpty)
    #expect(store.workspaceGroups.count == 1)
    #expect(store.workspaceGroups.first?.threads.map(\.id) == [t1.id, t2.id])
    #expect(store.noWorkspaceThreads.map(\.id) == [t3.id])

    store.togglePin(threadID: t1.id, now: Date(timeIntervalSince1970: 500))
    #expect(store.pinnedThreads.map(\.id) == [t1.id])
    #expect(store.workspaceGroups.first?.threads.map(\.id) == [t2.id])

    store.togglePin(threadID: t1.id)
    #expect(store.pinnedThreads.isEmpty)
    #expect(store.workspaceGroups.first?.threads.map(\.id) == [t1.id, t2.id])

    store.renameThread(threadID: t2.id, to: "  Renamed Beta  ")
    #expect(store.threads.first(where: { $0.id == t2.id })?.title == "Renamed Beta")
    store.renameThread(threadID: t2.id, to: "   ")
    #expect(store.threads.first(where: { $0.id == t2.id })?.title == "Renamed Beta")

    store.deleteThread(threadID: t1.id)
    #expect(store.selectedThreadID == nil)
    #expect(store.threads.contains(where: { $0.id == t1.id }) == false)
}

@Test("AppAppearance maps system, light, and dark to expected SwiftUI and UIKit styles")
func appAppearanceStyleMappings() {
    #expect(AppAppearance.allCases == [.system, .light, .dark])
    #expect(AppAppearance.system.colorScheme == nil)
    #expect(AppAppearance.system.userInterfaceStyle == .unspecified)
    #expect(AppAppearance.light.colorScheme == .light)
    #expect(AppAppearance.light.userInterfaceStyle == .light)
    #expect(AppAppearance.dark.colorScheme == .dark)
    #expect(AppAppearance.dark.userInterfaceStyle == .dark)
}

@Test("SpiritMarkdownParser parses headings, lists, blockquotes, tables, and fenced code via swift-markdown")
func markdownBlockParserCoverage() {
    let sample = """
    # Heading

    Intro paragraph with **bold** and `code`.

    - First item
    - Second item

    1. Step one
    2. Step two

    > Quoted note

    ```swift
    let x = 1
    ```

    | Col A | Col B |
    | --- | --- |
    | One | Two |
    """

    let blocks = SpiritMarkdownParser.parse(sample)
    #expect(blocks.count == 7)
    #expect(blocks[0] == .heading(level: 1, inlines: [.text("Heading")]))
    #expect(blocks[5] == .codeBlock(language: "swift", code: "let x = 1"))
    if case .table(_, let headers, let rows) = blocks[6] {
        #expect(headers.count == 2)
        #expect(rows.count == 1)
    } else {
        Issue.record("Expected table at index 6")
    }
}
