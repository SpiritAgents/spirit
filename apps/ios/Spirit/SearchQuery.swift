import Foundation

/// Search terms may match across fields, in any order.
struct SearchQuery {
    private let terms: [String]

    init(_ text: String) {
        terms = text.precomposedStringWithCompatibilityMapping.split(whereSeparator: \.isWhitespace).map(String.init)
    }

    var isEmpty: Bool { terms.isEmpty }

    func matches(_ fields: [String]) -> Bool {
        let text = fields.joined(separator: " ").precomposedStringWithCompatibilityMapping
        return terms.allSatisfy(text.localizedStandardContains)
    }
}
