import Foundation
import Observation

@MainActor
@Observable
final class InvoiceAuditViewModel {
    enum Problem {
        case load, local, changed, write, estimates, capacity
    }

    let initial: Invoice
    private let store: AuditNotebookStore
    private let service: InvoiceAuditServicing
    private(set) var snapshot: AuditSnapshot?
    private(set) var book = AuditNotebook()
    private(set) var findings = [AuditFinding]()
    private(set) var similar = [String: String]()
    private(set) var choices = [Estimate]()
    private(set) var lastAddition: InvoiceLineItem?
    private(set) var isBusy = false
    private(set) var isMatching = false
    private(set) var needsRefresh = false
    private(set) var problem: Problem?
    private var spanish = false
    private var matchingTask: Task<Void, Never>?
    private var generation = UUID()

    init(invoice: Invoice, userID: String, service: InvoiceAuditServicing,
         storage: AuditNotebookStore? = nil) {
        initial = invoice
        self.service = service
        store = storage ?? AuditNotebookStore(userID: userID, companyID: invoice.companyId, invoiceID: invoice.id)
    }

    var invoice: Invoice { snapshot?.invoice ?? initial }
    var currency: String { invoice.currencyCode?.uppercased() ?? "USD" }
    var canEdit: Bool {
        snapshot != nil && invoice.isEditable && invoice.amountPaid == 0 && !isBusy && !needsRefresh
    }
    var open: [AuditFinding] { findings.filter { book.decisions[$0.id] == nil } }
    var canAdjust: Bool {
        canEdit && linesBalance && snapshot?.scopeUnavailable == false
    }
    var potentialAmount: Decimal {
        guard canAdjust, !isMatching else { return .zero }
        return open.filter { $0.canAdd && similar[$0.id] == nil }.reduce(Decimal.zero) { $0 + $1.amount }
    }
    var reviewed: [AuditFinding] { findings.filter { book.decisions[$0.id] != nil } }
    var hasLimitedScope: Bool { snapshot?.estimate?.status != .approved || snapshot?.scope.isEmpty != false }
    var linesBalance: Bool {
        guard let snapshot else { return false }
        return snapshot.lines.reduce(Decimal.zero) { $0 + $1.lineTotal } == invoice.subtotal
    }
    var shouldWarn: Bool {
        hasLimitedScope || !open.isEmpty || !linesBalance ||
            reviewed.contains(where: { book.decisions[$0.id] == .needsApproval })
    }

    func load(spanish: Bool) async {
        guard !isBusy else { return }
        self.spanish = spanish
        isBusy = true
        defer { isBusy = false }
        await reload()
    }

    private func reload() async {
        problem = nil
        needsRefresh = true
        do {
            book = try store.read()
        } catch {
            problem = .local
            return
        }
        do {
            let fresh = try await service.load(invoice: initial, selectedEstimateID: book.selectedEstimateID)
            if snapshot?.invoice.updatedAt != fresh.invoice.updatedAt { lastAddition = nil }
            snapshot = fresh
            needsRefresh = false
            compare()
        } catch {
            problem = .load
        }
    }

    private func compare() {
        guard let snapshot else { return }
        matchingTask?.cancel()
        let token = UUID()
        generation = token
        findings = InvoiceAuditEngine.compare(lines: snapshot.lines, scope: snapshot.scope,
            approvedScope: snapshot.estimate?.status == .approved, evidence: book.evidence)
        similar = [:]
        let candidates = Dictionary(findings.filter(\.canAdd).map { ($0.id, $0.name) },
                                    uniquingKeysWith: { first, _ in first })
        let billed = Dictionary(snapshot.lines.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        isMatching = !candidates.isEmpty && !billed.isEmpty
        guard isMatching else { return }
        let useSpanish = spanish
        matchingTask = Task { [weak self] in
            let result = await Task.detached(priority: .userInitiated) {
                AuditLanguageCheck.relatedLines(candidates: candidates, billed: billed, spanish: useSpanish)
            }.value
            guard let self, self.generation == token, !Task.isCancelled else { return }
            self.similar = result
            self.isMatching = false
        }
    }

    private func save(_ next: AuditNotebook) -> Bool {
        do {
            book = try store.write(next)
            problem = nil
            return true
        } catch {
            problem = .local
            needsRefresh = true
            return false
        }
    }

    func upsert(_ item: AuditEvidence) -> Bool {
        guard canEdit else { return false }
        var next = book
        next.evidence.removeAll { $0.id == item.id }
        next.evidence.append(item)
        guard next.evidence.reduce(0, { $0 + ($1.image?.count ?? 0) }) <= 24 * 1024 * 1024 else {
            problem = .capacity
            return false
        }
        guard save(next) else { return false }
        compare()
        return true
    }

    func deleteEvidence(id: UUID) {
        guard !isBusy else { return }
        var next = book
        next.evidence.removeAll { $0.id == id }
        if save(next) { compare() }
    }

    func decide(_ finding: AuditFinding, _ decision: AuditNotebook.Decision?) {
        guard canEdit, findings.contains(finding) else { return }
        var next = book
        next.decisions[finding.id] = decision
        _ = save(next)
    }

    func listEstimates() async -> Bool {
        guard canEdit else { return false }
        isBusy = true
        defer { isBusy = false }
        do {
            choices = try await service.estimates(for: invoice)
            problem = nil
            return true
        } catch {
            problem = .estimates
            return false
        }
    }

    func chooseEstimate(_ id: String?) async {
        guard canEdit else { return }
        var next = book
        next.selectedEstimateID = id
        guard save(next) else { return }
        await load(spanish: spanish)
    }

    func relatedLine(for finding: AuditFinding) -> InvoiceLineItem? {
        let target = finding.invoiceLineID ?? similar[finding.id]
        return snapshot?.lines.first(where: { $0.id == target })
    }

    func canAdd(_ finding: AuditFinding) -> Bool {
        canAdjust && !isMatching && finding.canAdd
            && similar[finding.id] == nil && open.contains(finding)
    }

    /// Always reload after a write. A dropped response could mean the
    /// transaction committed, so never optimistically append or silently retry.
    func apply(_ operation: AuditRequest.Operation, finding: AuditFinding? = nil) async -> Invoice? {
        guard canEdit, !isMatching else { return nil }
        switch operation {
        case .add(let name, let amount):
            guard let finding, canAdd(finding), name == finding.name, amount == finding.amount else { return nil }
        case .remove(let id):
            guard canAdjust else { return nil }
            if let finding {
                guard open.contains(finding), finding.kind == .duplicate || finding.kind == .pending,
                      id == finding.invoiceLineID, relatedLine(for: finding) != nil else { return nil }
            } else {
                guard let lastAddition, lastAddition.id == id,
                      snapshot?.lines.contains(lastAddition) == true else { return nil }
            }
        case .send:
            break
        }
        // Another window can change approval or mark an expense returned
        // without changing the server invoice. Recheck both revisions.
        do {
            guard try store.read().revision == book.revision else {
                throw CocoaError(.fileWriteFileExists)
            }
        } catch {
            problem = .local
            needsRefresh = true
            return nil
        }
        let current = invoice
        let originalIDs = Set(snapshot?.lines.map(\.id) ?? [])
        isBusy = true
        defer { isBusy = false }
        do {
            let updated = try await service.apply(invoice: current, operation: operation)
            lastAddition = nil
            if case .send = operation {
                needsRefresh = true
                return updated
            }
            await reload()
            guard !needsRefresh, let snapshot else { return updated }
            guard snapshot.invoice.updatedAt >= updated.updatedAt else {
                problem = .changed
                needsRefresh = true
                return updated
            }
            // Offer undo only for the single new row at the exact revision
            // returned by this write. Never guess after another user's edit.
            if case .add(let name, let amount) = operation,
               snapshot.invoice.updatedAt == updated.updatedAt {
                let added = snapshot.lines.filter { !originalIDs.contains($0.id) }
                if added.count == 1, let line = added.first, line.name == name, line.lineTotal == amount {
                    lastAddition = line
                }
            }
            return snapshot.invoice
        } catch {
            problem = .write
            if case APIError.server(code: "CONFLICT", message: _) = error { problem = .changed }
            needsRefresh = true
            return nil
        }
    }
}
