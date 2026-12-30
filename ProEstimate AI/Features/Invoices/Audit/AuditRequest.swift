import Foundation

/// Explicit allowlist for the wire. The invoice service must never receive
/// receipt images, reference numbers, private notes or the OCR transcript.
struct AuditRequest: Encodable, Sendable {
    let expectedUpdatedAt: String
    let action: String?
    let name: String?
    let amount: Decimal?
    let lineItemId: String?

    enum Operation: Sendable {
        case add(name: String, amount: Decimal)
        case remove(lineID: String)
        case send
    }

    init(version: Date, operation: Operation) {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        expectedUpdatedAt = iso.string(from: version)
        switch operation {
        case .add(let label, let value):
            action = "add"
            name = label
            amount = value
            lineItemId = nil
        case .remove(let id):
            action = "remove"
            name = nil
            amount = nil
            lineItemId = id
        case .send:
            action = nil
            name = nil
            amount = nil
            lineItemId = nil
        }
    }
}

struct AuditSnapshot: Sendable {
    let invoice: Invoice
    let lines: [InvoiceLineItem]
    let estimate: Estimate?
    let scope: [EstimateLineItem]
    let scopeUnavailable: Bool
}

@MainActor
protocol InvoiceAuditServicing {
    func load(invoice: Invoice, selectedEstimateID: String?) async throws -> AuditSnapshot
    func estimates(for invoice: Invoice) async throws -> [Estimate]
    func apply(invoice: Invoice, operation: AuditRequest.Operation) async throws -> Invoice
}
