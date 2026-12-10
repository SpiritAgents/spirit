import SwiftUI
import UIKit

enum AppAppearance: String, CaseIterable, Identifiable, Sendable {
    static let storageKey = "spirit.appearance"

    case system
    case light
    case dark

    var id: String { rawValue }

    var titleKey: String.LocalizationValue {
        switch self {
        case .system: "settings.appearance.system"
        case .light: "settings.appearance.light"
        case .dark: "settings.appearance.dark"
        }
    }

    var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }

    var userInterfaceStyle: UIUserInterfaceStyle {
        switch self {
        case .system: .unspecified
        case .light: .light
        case .dark: .dark
        }
    }

    /// Synchronizes UIKit windows (including presented sheets, full-screen covers, alerts, and
    /// Liquid Glass UIKit surfaces) with the selected appearance immediately.
    @MainActor
    func applyToConnectedWindows() {
        let style = userInterfaceStyle
        for scene in UIApplication.shared.connectedScenes {
            guard let windowScene = scene as? UIWindowScene else { continue }
            for window in windowScene.windows {
                window.overrideUserInterfaceStyle = style
            }
        }
    }
}
