import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

struct AuditFinding: Identifiable, Hashable, Sendable {
    enum Kind: String, Sendable {
        case missing, short, duplicate, pending, possibleMatch, duplicateEvidence, unverified
    }

    let id: String
    let kind: Kind
    let name: String
    let amount: Decimal
    let evidenceID: UUID?
    let estimateLineID: String?
    let invoiceLineID: String?
    let relatedName: String?
    let canAdd: Bool
}

/// Compares pre-tax, markup-inclusive line totals, just as estimate conversion
/// does. A finding is a review task, never a change to the invoice.
enum InvoiceAuditEngine {
    static func compare(
        lines: [InvoiceLineItem],
        scope: [EstimateLineItem],
        approvedScope: Bool,
        evidence: [AuditEvidence]
    ) -> [AuditFinding] {
        let bills = lines.sorted { $0.id < $1.id }.map { Row(invoice: $0) }
        let estimate = scope.sorted { $0.id < $1.id }.map { Row(estimate: $0, approved: approvedScope) }
        let records = evidence.sorted { $0.id.uuidString < $1.id.uuidString }.map { Row(evidence: $0) }
        var findings = [AuditFinding]()
        var seen = Set<String>()

        func report(_ kind: AuditFinding.Kind, _ row: Row, related: Row? = nil, amount: Decimal? = nil) {
            let id = [kind.rawValue, row.version, related?.version ?? ""].joined(separator: ".")
            guard seen.insert(id).inserted else { return }
            findings.append(AuditFinding(
                id: id, kind: kind, name: row.name, amount: amount ?? row.amount,
                evidenceID: row.evidenceID, estimateLineID: row.estimateID,
                invoiceLineID: row.invoiceID ?? related?.invoiceID,
                relatedName: related?.name, canAdd: kind == .missing && row.approved && row.valid
            ))
        }

        // Flag extra copies only. A repeated price alone never identifies a duplicate.
        var original = [String: Row]()
        var byName = [String: [Row]]()
        var billIDs = Set<String>()
        for bill in bills {
            guard let id = bill.invoiceID, billIDs.insert(id).inserted else { continue }
            byName[bill.key, default: []].append(bill)
            guard bill.valid else { continue }
            let signature = bill.key + "|" + bill.amount.description
            if let prior = original[signature] {
                report(.duplicate, bill, related: prior)
            } else {
                original[signature] = bill
            }
        }

        // A duplicate receipt is evidence of a single purchase, even if OCR
        // changed the label. Conflicting copies cannot authorize a charge.
        var unique = [Row]()
        var conflicts = Set<String>()
        for record in records {
            if let prior = unique.first(where: { $0.sameEvidence(as: record) }) {
                report(.duplicateEvidence, record, related: prior)
                if prior.key != record.key || prior.amount != record.amount || prior.approved != record.approved {
                    conflicts.insert(prior.version)
                }
            } else {
                unique.append(record)
            }
        }

        var expected = [Row]()
        var draftMatches = Set<String>()
        let sources = estimate + unique
        let quotedByName = Dictionary(grouping: estimate, by: \.key)
        let pendingByName = Dictionary(grouping: sources.filter { !$0.approved }, by: \.key)
        let approvedByName = Dictionary(grouping: sources.filter { $0.approved }, by: \.key)
        for item in sources {
            let existing = byName[item.key] ?? []
            // Approval of the linked estimate is shown once in the review header.
            if item.estimateID != nil, !item.approved, item.valid,
               let covered = existing.first(where: {
                   $0.amount == item.amount && !draftMatches.contains($0.version)
               }) {
                draftMatches.insert(covered.version)
                continue
            }
            if !item.approved || !item.valid || conflicts.contains(item.version) {
                let pending = item.kind == .changeOrder && !item.approved
                // A pending line ID enables a removal action. Never offer it
                // based solely on a shared label or an ambiguous allocation.
                let exact = existing.filter { $0.amount == item.amount }
                let canIdentify = item.valid && exact.count == 1
                    && approvedByName[item.key] == nil && pendingByName[item.key]?.count == 1
                report(pending ? .pending : .unverified, item, related: canIdentify ? exact.first : nil)
                continue
            }
            // A receipt or time log can substantiate work already in the quote.
            // Never count both as independent omissions, even at different prices.
            if item.evidenceID != nil, let quoted = quotedByName[item.key]?.first {
                if !quoted.approved || !quoted.valid || item.amount != quoted.amount || item.kind == .changeOrder {
                    report(.possibleMatch, item, related: quoted)
                }
                continue
            }
            expected.append(item)
        }

        // Reserve exact matches first, before considering differences or
        // fuzzy names. A bill can satisfy at most one expected line.
        var used = Set<String>()
        var unmatched = [Row]()
        for item in expected {
            let match = byName[item.key]?.first {
                $0.amount == item.amount && !used.contains($0.version)
            }
            if let match {
                used.insert(match.version)
            } else {
                unmatched.append(item)
            }
        }

        let unmatchedByName = Dictionary(grouping: unmatched, by: \.key)
        for item in unmatched {
            let same = byName[item.key] ?? []
            if let other = pendingByName[item.key]?.first {
                report(.unverified, item, related: other)
                continue
            }
            if let bill = same.first {
                // Split lines, credits, and many-to-one matches are ambiguous.
                if same.count == 1, bill.valid, !used.contains(bill.version),
                   unmatchedByName[item.key]?.count == 1,
                   bill.amount < item.amount {
                    used.insert(bill.version)
                    report(.short, item, related: bill, amount: item.amount - bill.amount)
                } else {
                    report(.possibleMatch, item, related: bill)
                }
                continue
            }

            // Similar labels are hints, never proof of coverage. Avoid offering
            // to add a second item that could refer to the same source.
            if let possible = bills.first(where: { item.resembles($0) }) {
                report(.possibleMatch, item, related: possible)
            } else if let related = expected.first(where: {
                $0.version != item.version && item.resembles($0)
            }) {
                report(.possibleMatch, item, related: related)
            } else {
                report(.missing, item)
            }
        }
        return findings
    }

    private struct Row {
        let name: String
        let key: String
        let compactKey: String
        let words: Set<String>
        let amount: Decimal
        let approved: Bool
        let kind: AuditEvidence.Kind
        let reference: String
        let photo: String?
        let invoiceID: String?
        let estimateID: String?
        let evidenceID: UUID?
        let version: String

        var valid: Bool {
            !key.isEmpty && name.count <= 500 && amount > 0 && amount < Decimal(10_000_000_000)
        }

        init(invoice: InvoiceLineItem) {
            self.init(name: invoice.name, total: invoice.lineTotal, approved: true, invoiceID: invoice.id,
                      detail: [invoice.invoiceId, invoice.quantity.description, invoice.unit,
                               invoice.unitCost.description, invoice.description ?? ""])
        }

        init(estimate: EstimateLineItem, approved: Bool) {
            self.init(name: estimate.name, total: estimate.lineTotal, approved: approved, estimateID: estimate.id,
                      detail: [estimate.estimateId, estimate.quantity.description, estimate.unit,
                               estimate.unitCost.description, estimate.description ?? "",
                               estimate.markupPercent.description, estimate.taxRate.description])
        }

        init(evidence: AuditEvidence) {
            self.init(name: evidence.name, total: evidence.amount, approved: evidence.approved,
                      evidence: evidence, detail: [])
        }

        private init(
            name: String, total: Decimal, approved: Bool, invoiceID: String? = nil,
            estimateID: String? = nil, evidence: AuditEvidence? = nil, detail: [String]
        ) {
            self.invoiceID = invoiceID
            self.estimateID = estimateID
            self.evidenceID = evidence?.id
            self.name = name
            self.key = Self.normalized(name)
            self.compactKey = key.replacingOccurrences(of: " ", with: "")
            // Singular / plural similarities are hints only, never exact matches.
            self.words = Set(key.split(separator: " ").map { word in
                word.count > 3 && word.last == "s" ? String(word.dropLast()) : String(word)
            })
            self.approved = approved
            self.kind = evidence?.kind ?? .scope
            self.reference = Self.normalized(evidence?.reference ?? "").replacingOccurrences(of: " ", with: "")
            self.photo = evidence?.image.flatMap { $0.isEmpty ? nil : Self.fingerprint($0) }
            var value = total.isNaN ? Decimal.zero : total
            var rounded = Decimal.zero
            NSDecimalRound(&rounded, &value, 2, .plain)
            self.amount = rounded
            let identity = [invoiceID ?? "", estimateID ?? "", evidence?.id.uuidString ?? ""]
            let content = [name, total.description, kind.rawValue, String(approved),
                           evidence?.reference ?? "", photo ?? ""]
            let bytes = (identity + content + detail).map { "\($0.utf8.count):\($0)" }.joined()
            self.version = Self.fingerprint(Data(bytes.utf8))
        }

        func sameEvidence(as other: Row) -> Bool {
            guard kind == other.kind else { return false }
            if evidenceID == other.evidenceID { return true }
            guard kind == .receipt else { return false }
            if photo != nil, photo == other.photo { return true }
            if !reference.isEmpty || !other.reference.isEmpty {
                return reference == other.reference
            }
            return valid && key == other.key && amount == other.amount
        }

        func resembles(_ other: Row) -> Bool {
            guard !key.isEmpty, !other.key.isEmpty else { return false }
            if compactKey == other.compactKey { return true }
            let common = words.intersection(other.words)
            guard common.contains(where: { $0.count >= 3 && $0.contains(where: { $0.isLetter }) }) else {
                return false
            }
            return common.count == min(words.count, other.words.count)
                || common.count * 2 > max(words.count, other.words.count)
                || (amount == other.amount && common.count * 2 >= max(words.count, other.words.count))
        }

        private static func normalized(_ value: String) -> String {
            value.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
                          locale: Locale(identifier: "en_US_POSIX"))
                .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
                .joined(separator: " ")
        }

        // A content revision key survives relaunches and never stores a photo
        // or receipt number in a dismissal ID. Swift's hashValue is randomized.
        private static func fingerprint(_ data: Data) -> String {
            #if canImport(CryptoKit)
            return Data(SHA256.hash(data: data)).base64EncodedString()
            #else
            // Foundation-only command-line regression runners.
            let value = data.reduce(UInt64(14_695_981_039_346_656_037)) {
                ($0 ^ UInt64($1)) &* 1_099_511_628_211
            }
            return String(value, radix: 16)
            #endif
        }
    }
}
