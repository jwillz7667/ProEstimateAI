import Foundation

@MainActor
private final class AuditFixture: InvoiceAuditServicing {
    var failure: APIError?
    var operations = 0
    var loads = 0
    var unbalanced = false
    var unavailable = false
    var selected: String?
    private var latest: Invoice?
    private var added: InvoiceLineItem?

    func load(invoice: Invoice, selectedEstimateID: String?) async throws -> AuditSnapshot {
        loads += 1
        selected = selectedEstimateID
        let line = InvoiceLineItem(id: "base", invoiceId: invoice.id, name: "Original",
            description: nil, quantity: 1, unit: "ea", unitCost: invoice.subtotal,
            lineTotal: invoice.subtotal, sortOrder: 0)
        let lines = [line] + (added.map { [$0] } ?? [])
        return AuditSnapshot(invoice: latest ?? invoice, lines: unbalanced ? [] : lines,
                             estimate: nil, scope: [], scopeUnavailable: unavailable)
    }

    func estimates(for invoice: Invoice) async throws -> [Estimate] { [] }

    func apply(invoice: Invoice, operation: AuditRequest.Operation) async throws -> Invoice {
        operations += 1
        if let failure { throw failure }
        let delta: Decimal
        switch operation {
        case .add(let name, let amount):
            added = InvoiceLineItem(id: "new", invoiceId: invoice.id, name: name, description: nil,
                                    quantity: 1, unit: "ea", unitCost: amount, lineTotal: amount, sortOrder: 1)
            delta = amount
        case .remove(let id):
            guard let line = added, line.id == id else { throw InvoiceServiceError.notFound }
            added = nil
            delta = -line.lineTotal
        case .send:
            return invoice
        }
        let encoded = try JSONEncoder().encode(invoice)
        guard var fields = try JSONSerialization.jsonObject(with: encoded) as? [String: Any] else {
            throw InvoiceServiceError.notFound
        }
        fields["updated_at"] = invoice.updatedAt.timeIntervalSinceReferenceDate + 1
        fields["subtotal"] = NSDecimalNumber(decimal: invoice.subtotal + delta)
        fields["total_amount"] = NSDecimalNumber(decimal: invoice.totalAmount + delta)
        fields["amount_due"] = NSDecimalNumber(decimal: invoice.amountDue + delta)
        let updated = try JSONDecoder().decode(Invoice.self, from: JSONSerialization.data(withJSONObject: fields))
        latest = updated
        return updated
    }
}

@MainActor
func runAuditWorkflowTests() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let draft = MockInvoiceService.sampleInvoices[2]
    let user = "test/../account"
    let store = AuditNotebookStore(userID: user, companyID: draft.companyId, invoiceID: draft.id, root: directory)
    let service = AuditFixture()
    let model = InvoiceAuditViewModel(invoice: draft, userID: user, service: service, storage: store)
    await model.load(spanish: false)
    precondition(model.canEdit && model.shouldWarn && model.linesBalance)
    await model.chooseEstimate("other")
    precondition(service.selected == "other" && service.operations == 0)
    let stale = try store.read()
    var receipt = AuditEvidence(kind: .receipt, name: "Tile", amount: Decimal(4567) / 100,
                                reference: "Private", approved: false, image: Data([1, 2, 3]))
    precondition(model.upsert(receipt))
    let saved = try store.read()
    precondition(saved.evidence == [receipt] && model.open.first?.canAdd == false)
    do {
        _ = try store.write(stale)
        preconditionFailure("A stale window replaced newer evidence")
    } catch CocoaError.fileWriteFileExists {}
    for (other, company, id) in [("outsider", draft.companyId, draft.id),
                                (user, "other-company", draft.id), (user, draft.companyId, "other-id")] {
        let isolated = try AuditNotebookStore(userID: other, companyID: company, invoiceID: id, root: directory).read()
        precondition(isolated.evidence.isEmpty)
    }
    let add = AuditRequest.Operation.add(name: receipt.name, amount: receipt.amount)
    let denied = await model.apply(add, finding: model.open.first)
    precondition(denied == nil && service.operations == 0)
    receipt.approved = true
    precondition(model.upsert(receipt))
    while model.isMatching { await Task.yield() }
    guard let finding = model.open.first else { preconditionFailure("Missing approved item") }
    precondition(model.potentialAmount == receipt.amount && model.canAdd(finding))
    model.decide(finding, .covered)
    precondition(model.open.isEmpty && !model.canAdd(finding))
    model.decide(finding, nil)
    let mismatch = await model.apply(.add(name: "Changed", amount: 300), finding: finding)
    let wrongRemoval = await model.apply(.remove(lineID: "base"), finding: finding)
    precondition(mismatch == nil && wrongRemoval == nil && service.operations == 0)
    service.failure = .server(code: "CONFLICT", message: "stale")
    let failed = await model.apply(add, finding: finding)
    let retry = await model.apply(add, finding: finding)
    precondition(failed == nil && retry == nil && model.problem == .changed && service.operations == 1)
    service.failure = nil
    await model.load(spanish: true)
    while model.isMatching { await Task.yield() }
    let previousLoads = service.loads
    let result = await model.apply(add, finding: finding)
    precondition(result != nil && service.loads == previousLoads + 1 && service.operations == 2)
    precondition(model.linesBalance && model.lastAddition?.id == "new" && model.open.isEmpty)
    let unrelated = await model.apply(.remove(lineID: "base"))
    precondition(unrelated == nil && service.operations == 2)
    let undone = await model.apply(.remove(lineID: "new"))
    precondition(undone?.subtotal == draft.subtotal && model.lastAddition == nil && service.operations == 3)
    precondition(model.open.first == finding)
    service.unavailable = true
    await model.load(spanish: true)
    while model.isMatching { await Task.yield() }
    precondition(!model.canAdjust && !model.canAdd(finding) && model.potentialAmount == 0)
    service.unavailable = false
    await model.load(spanish: true)
    while model.isMatching { await Task.yield() }
    var fromOtherWindow = try store.read()
    fromOtherWindow.decisions[finding.id] = .returned
    _ = try store.write(fromOtherWindow)
    let outdated = await model.apply(add, finding: finding)
    precondition(outdated == nil && model.problem == .local && model.needsRefresh && service.operations == 3)
    service.unbalanced = true
    await model.load(spanish: true)
    precondition(!model.linesBalance && !model.canAdd(finding))
    model.deleteEvidence(id: receipt.id)
    precondition(model.book.evidence.isEmpty)
    service.failure = .network("response lost")
    let uncertain = await model.apply(.send)
    let blocked = await model.apply(.send)
    precondition(uncertain == nil && blocked == nil && model.needsRefresh && service.operations == 4)
    let sent = InvoiceAuditViewModel(invoice: .sample, userID: user, service: AuditFixture(), storage: store)
    await sent.load(spanish: false)
    precondition(!sent.canEdit && !sent.upsert(receipt))
    try AuditNotebookStore.eraseUser(user, root: directory)
    let erased = try store.read()
    precondition(erased.selectedEstimateID == nil && erased.decisions.isEmpty)

    // Mirror the app's JSON key strategy and ensure the wire accepts no private fields.
    let date = Date(timeIntervalSince1970: 1_700_000_000.123)
    let encoder = JSONEncoder()
    encoder.keyEncodingStrategy = .convertToSnakeCase
    for operation in [add, .remove(lineID: "x"), .send] {
        let request = AuditRequest(version: date, operation: operation)
        let endpoint: APIEndpoint
        let keys: Set<String>
        switch operation {
        case .send:
            endpoint = .sendReviewedInvoice(id: "i", body: request)
            keys = ["expected_updated_at"]
            precondition(endpoint.path == "/invoices/i/send")
        case .add, .remove:
            endpoint = .auditAdjustment(id: "i", body: request)
            keys = request.action == "add" ? ["action", "name", "amount", "expected_updated_at"]
                                          : ["action", "line_item_id", "expected_updated_at"]
            precondition(endpoint.path == "/invoices/i/audit-adjustments")
        }
        precondition(endpoint.method == .post && endpoint.requiresAuth)
        guard let body = endpoint.body,
              let decoded = try JSONSerialization.jsonObject(with: encoder.encode(body)) as? [String: Any]
        else { preconditionFailure("Missing API body") }
        precondition(Set(decoded.keys) == keys)
        precondition(decoded["expected_updated_at"] as? String == "2023-11-14T22:13:20.123Z")
        if case .add = operation { precondition(decoded["amount"] as? Double == 45.67) }
    }
}
