import Foundation
#if canImport(NaturalLanguage)
import NaturalLanguage
#endif

/// Use on-device sentence vectors to surface differently phrased work. The
/// model can only ask for review. It cannot authorize, add or hide a charge.
enum AuditLanguageCheck {
    nonisolated static func relatedLines(
        candidates: [String: String], billed: [String: String], spanish: Bool
    ) -> [String: String] {
        #if canImport(NaturalLanguage)
        guard !candidates.isEmpty, !billed.isEmpty,
              let model = NLEmbedding.sentenceEmbedding(for: spanish ? .spanish : .english)
        else { return [:] }
        func vector(_ name: String) -> [Double]? {
            guard let values = model.vector(for: String(name.prefix(160))) else { return nil }
            let length = values.reduce(0.0) { $0 + $1 * $1 }.squareRoot()
            guard length > 0 else { return nil }
            return values.map { $0 / length }
        }
        // Bound work for long imported estimates. Unexamined rows stay visible.
        let targets = billed.keys.sorted().prefix(100).compactMap { key -> (String, [Double])? in
            guard let name = billed[key], let v = vector(name) else { return nil }
            return (key, v)
        }
        var suggestions = [String: String]()
        for key in candidates.keys.sorted().prefix(50) {
            guard !Task.isCancelled else { break }
            guard let name = candidates[key], let v = vector(name) else { continue }
            var best = 0.84
            for (id, other) in targets {
                let similarity = zip(v, other).reduce(0.0) { $0 + $1.0 * $1.1 }
                if similarity > best {
                    suggestions[key] = id
                    best = similarity
                }
            }
        }
        return suggestions
        #else
        return [:]
        #endif
    }
}
