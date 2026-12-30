import Foundation

@MainActor
struct LiveInvoiceAuditService: InvoiceAuditServicing {
    let invoices: InvoiceServiceProtocol
    let estimatesService: EstimateServiceProtocol
    let api: APIClientProtocol

    init(invoices: InvoiceServiceProtocol = LiveInvoiceService(),
         estimates: EstimateServiceProtocol = LiveEstimateService(),
         api: APIClientProtocol = APIClient.shared) {
        self.invoices = invoices
        self.estimatesService = estimates
        self.api = api
    }

    func estimates(for invoice: Invoice) async throws -> [Estimate] {
        try await estimatesService.listByProject(projectId: invoice.projectId)
            .filter { $0.companyId == invoice.companyId && $0.projectId == invoice.projectId }
    }

    func load(invoice: Invoice, selectedEstimateID: String?) async throws -> AuditSnapshot {
        // Read the version on both sides of the line fetch. Never inspect a
        // cached list paired with a newer header after a concurrent edit.
        let first = try await invoices.getInvoice(id: invoice.id)
        guard first.companyId == invoice.companyId, first.projectId == invoice.projectId,
              first.id == invoice.id else { throw InvoiceServiceError.notFound }
        let items = try await invoices.getLineItems(invoiceId: first.id)
        let latest = try await invoices.getInvoice(id: first.id)
        guard first == latest, items.allSatisfy({ $0.invoiceId == latest.id }) else {
            throw InvoiceServiceError.notFound
        }
        var estimate: Estimate?
        var scope = [EstimateLineItem]()
        var unavailable = false
        if let id = selectedEstimateID ?? latest.estimateId {
            do {
                let quote = try await estimatesService.getEstimate(id: id)
                guard quote.id == id, quote.companyId == latest.companyId,
                      quote.projectId == latest.projectId else { throw InvoiceServiceError.notFound }
                let source = try await estimatesService.getLineItems(estimateId: id)
                guard source.allSatisfy({ $0.estimateId == id }),
                      try await estimatesService.getEstimate(id: id) == quote else {
                    throw InvoiceServiceError.notFound
                }
                estimate = quote
                scope = source
            } catch {
                // An archived estimate should not remove access to the invoice.
                // The view explicitly identifies an incomplete comparison.
                unavailable = true
            }
        }
        try Task.checkCancellation()
        return AuditSnapshot(invoice: latest, lines: items, estimate: estimate, scope: scope,
                             scopeUnavailable: unavailable)
    }

    func apply(invoice: Invoice, operation: AuditRequest.Operation) async throws -> Invoice {
        let body = AuditRequest(version: invoice.updatedAt, operation: operation)
        if case .send = operation {
            return try await api.request(.sendReviewedInvoice(id: invoice.id, body: body))
        }
        return try await api.request(.auditAdjustment(id: invoice.id, body: body))
    }
}
