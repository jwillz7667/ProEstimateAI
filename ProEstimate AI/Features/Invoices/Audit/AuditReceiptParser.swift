import Foundation

/// Extracts suggestions from OCR rows. The caller must let the contractor choose
/// which values to use. A gross total is never a substitute for a missing subtotal.
struct AuditReceiptSuggestion: Sendable {
    let name: String?
    let amount: Decimal?
    let reference: String?

    var isEmpty: Bool { name == nil && amount == nil && reference == nil }
}

enum AuditReceiptParser {
    private static let subtotalLabel = #"(?i)^(?:sub[\s-]*total|pre[\s-]*tax(?:\s+amount)?|total\s+before\s+tax|(?:total\s+)?antes\s+de\s+(?:impuestos|iva)|importe\s+neto|total\s+sin\s+(?:impuestos|iva))\b\s*[:=]?\s*"#
    private static let referenceLabel = #"(?i)^(?:receipt|invoice|reference|ref\.?|ticket|order|change\s+order|estimate|recibo|factura|folio|referencia|pedido|orden(?:\s+de\s+cambio)?|presupuesto)\b\s*(?:no\.?|n[º°]|number|núm\.?)?\s*[:#]?\s*"#

    static func parse(_ rows: [String]) -> AuditReceiptSuggestion {
        let lines = rows.prefix(250).map {
            String($0.prefix(256)).trimmingCharacters(in: .whitespacesAndNewlines)
        }.filter { !$0.isEmpty }
        var amounts = Set<Decimal>()
        var references = Set<String>()
        var name: String?
        for (index, line) in lines.enumerated() {
            if let label = line.range(of: subtotalLabel, options: .regularExpression) {
                let remainder = String(line[label.upperBound...])
                let next = index + 1 < lines.count ? lines[index + 1] : ""
                if let amount = money(remainder.isEmpty ? next : remainder) {
                    amounts.insert(amount)
                }
            } else if let label = line.range(of: referenceLabel, options: .regularExpression) {
                let candidate = String(line[label.upperBound...])
                if candidate.range(of: #"^[a-zA-Z0-9][a-zA-Z0-9./_-]{1,39}$"#, options: .regularExpression) != nil,
                   candidate.contains(where: { $0.isNumber }) {
                    references.insert(candidate)
                }
            } else if index < 5, name == nil, (2...90).contains(line.count),
                      line.range(of: #"(?i)^(?:total|tax|sales\s+tax|iva|impuestos|fecha|date|cash|card|visa|mastercard|amex|debit|credit|amount|balance|tel|phone|www|https?)\b"#, options: .regularExpression) == nil,
                      line.range(of: #"^\p{L}[\p{L}\p{M}\p{N} ’'&.,#/-]+$"#, options: .regularExpression) != nil {
                name = line
            }
        }
        return AuditReceiptSuggestion(
            name: name,
            amount: amounts.count == 1 ? amounts.first : nil,
            reference: references.count == 1 ? references.first : nil
        )
    }

    /// Currency OCR must be unambiguous, positive, and have at most two
    /// fractional digits. Grouped digits require an explicit decimal separator.
    private static func money(_ text: String) -> Decimal? {
        let number = text.replacingOccurrences(
            of: #"^[$€£]\s*"#, with: "", options: .regularExpression
        )
        let pattern = #"^(?:[0-9]{1,10}(?:[.,][0-9]{1,2})?|[0-9]{1,3}(?:,[0-9]{3}){1,3}\.[0-9]{2}|[0-9]{1,3}(?:\.[0-9]{3}){1,3},[0-9]{2})$"#
        guard number.range(of: pattern, options: .regularExpression) != nil else { return nil }
        var normalized = number
        if let decimal = number.lastIndex(where: { $0 == "." || $0 == "," }) {
            let digits = String(number[..<decimal].filter { $0.isNumber })
            normalized = digits + "." + String(number[number.index(after: decimal)...])
        }
        guard let value = Decimal(string: normalized, locale: Locale(identifier: "en_US_POSIX")),
              !value.isNaN, value > 0, value < 10_000_000_000 else { return nil }
        return value
    }
}
