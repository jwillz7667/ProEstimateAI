import Foundation

func runInvoiceAuditTests() {
    func bill(_ id: String, _ name: String, _ amount: Decimal) -> InvoiceLineItem {
        InvoiceLineItem(id: id, invoiceId: "invoice", name: name, description: nil,
                        quantity: 1, unit: "ea", unitCost: amount, lineTotal: amount, sortOrder: 0)
    }

    func scope(_ id: String, _ name: String, _ amount: Decimal) -> EstimateLineItem {
        EstimateLineItem(id: id, estimateId: "estimate", parentLineItemId: nil,
                         sourceMaterialSuggestionId: nil, category: .materials, itemType: nil,
                         name: name, description: nil, quantity: 3, unit: "ea", unitCost: 5,
                         markupPercent: 25, taxRate: 7, lineTotal: amount, sortOrder: 0)
    }

    func record(
        _ kind: AuditEvidence.Kind, _ name: String, _ amount: Decimal,
        _ approved: Bool = true, ref: String = ""
    ) -> AuditEvidence {
        AuditEvidence(kind: kind, name: name, amount: amount, reference: ref, approved: approved, image: nil)
    }

    func check(
        _ lines: [InvoiceLineItem] = [], _ estimate: [EstimateLineItem] = [],
        _ evidence: [AuditEvidence] = [], approved: Bool = true
    ) -> [AuditFinding] {
        let result = InvoiceAuditEngine.compare(
            lines: lines, scope: estimate, approvedScope: approved, evidence: evidence
        )
        precondition(Set(result.map(\.id)).count == result.count, "Unique review identities")
        precondition(result.allSatisfy { !$0.canAdd || ($0.kind == .missing && $0.amount > 0) })
        return result
    }

    let quoted = scope("s", "Café – Tile", 75)
    let installed = bill("b", "  CAFE   tile ", 75)
    let purchase = record(.receipt, "Café Tile", 75, ref: "SHOP-204")
    precondition(check().isEmpty)
    precondition(check([installed], [quoted], [purchase]).isEmpty, "One job, one charge")
    let gap = check([], [quoted], [purchase])
    precondition(gap.count == 1 && gap[0].estimateLineID == "s")
    precondition(gap[0].canAdd && gap[0].amount == 75, "Use the authoritative line total")
    let draft = check([], [quoted], approved: false)
    precondition(draft.count == 1 && draft[0].kind == .unverified && !draft[0].canAdd)
    precondition(check([installed], [quoted], approved: false).isEmpty)
    precondition(check([], [quoted], [purchase], approved: false).allSatisfy { !$0.canAdd })
    let related = check([], [quoted], [record(.receipt, "Café Tile", 42)])
    precondition(related.filter(\.canAdd).count == 1, "Different cost and sell price cannot double count")
    precondition(related.contains { $0.kind == .possibleMatch && !$0.canAdd })

    let change = record(.changeOrder, "More outlets", 100, false)
    let billedChange = bill("change", "More outlets", 100)
    let blocked = check([billedChange], [], [change])
    precondition(blocked.count == 1 && blocked[0].kind == .pending && !blocked[0].canAdd)
    precondition(blocked[0].invoiceLineID == "change" && blocked[0].evidenceID == change.id)
    let otherBill = check([bill("previous", "More outlets", 40)], [], [change])
    precondition(otherBill[0].kind == .pending && otherBill[0].invoiceLineID == nil)
    let authorized = check([billedChange], [scope("s", "More outlets", 100)], [change])
    precondition(authorized.first?.kind == .pending && authorized.first?.invoiceLineID == nil)
    var accepted = change
    accepted.approved = true
    precondition(check([billedChange], [], [accepted]).isEmpty)
    precondition(check([], [], [accepted]).first?.canAdd == true)
    for kind in AuditEvidence.Kind.allCases {
        let unchecked = record(kind, "Extra material", 10, false)
        precondition(check([], [], [unchecked]).first?.canAdd == false)
    }

    let cent = Decimal(1) / 100
    let under = check([bill("b", "Cafe Tile", 75 - cent)], [quoted], [purchase])
    precondition(under.count == 1 && under[0].kind == .short && under[0].amount == cent)
    precondition(!under[0].canAdd && under[0].invoiceLineID == "b")
    precondition(check([bill("b", "Cafe Tile", 75 - 2 * cent)], [quoted])[0].id != under[0].id)
    precondition(check([bill("b", "Cafe Tile", 76)], [quoted]).allSatisfy { !$0.canAdd })
    let split = check([bill("b1", "Cafe Tile", 25), bill("b2", "Cafe Tile", 50)], [quoted])
    precondition(split.first?.kind == .possibleMatch, "Never infer a shortage from half of a split")
    let repeated = check([installed], [scope("a", "Cafe Tile", 100), quoted])
    precondition(repeated.count == 1 && repeated[0].estimateLineID == "a")
    precondition(repeated[0].kind == .possibleMatch && !repeated[0].canAdd)
    let similar = check([bill("sim", "Café Tile install", 80)], [quoted])
    precondition(similar.first?.kind == .possibleMatch && similar.first?.invoiceLineID == "sim")
    precondition(similar[0].relatedName == "Café Tile install" && !similar[0].canAdd)
    precondition(check([bill("c", "Cafe tiles", 75)], [quoted]).first?.kind == .possibleMatch)
    precondition(check([bill("other", "Dumpster", 75)], [quoted]).first?.kind == .missing)

    let extra = bill("z", "cafe-tile", 75)
    let duplicate = check([extra, installed], [quoted])
    precondition(duplicate.count == 1 && duplicate[0].kind == .duplicate)
    precondition(duplicate[0].invoiceLineID == "z" && !duplicate[0].canAdd)
    precondition(duplicate == check([installed, extra], [quoted]), "Stable after reload or sorting")
    precondition(check([installed, installed], [quoted]).isEmpty, "Repeated page entries share one ID")

    let repeatedPurchase = record(.receipt, "Cafe tile", 75, ref: "shop 204")
    let receipts = check([], [], [purchase, repeatedPurchase])
    precondition(receipts.filter { $0.kind == .duplicateEvidence }.count == 1)
    precondition(receipts.filter(\.canAdd).count == 1)
    precondition(receipts == check([], [], [repeatedPurchase, purchase]))
    var mismatch = repeatedPurchase
    mismatch.amount = 99
    precondition(check([], [], [purchase, mismatch]).allSatisfy { !$0.canAdd })
    var photographed = purchase
    photographed.image = Data([1, 2, 3])
    mismatch.image = photographed.image
    mismatch.reference = "other"
    precondition(check([], [], [photographed, mismatch]).contains { $0.kind == .duplicateEvidence })
    let firstVersion = check([], [], [photographed])[0].id
    photographed.image = Data([1, 2, 4])
    precondition(check([], [], [photographed])[0].id != firstVersion)
    let photoVersion = check([], [], [photographed])[0].id
    photographed.reference = "new reference"
    precondition(check([], [], [photographed])[0].id != photoVersion)
    precondition(check([], [scope("s", "Café – Tile", 76)])[0].id != gap[0].id)
    precondition(check([bill("else", "Oak", 40)], [quoted])[0].id == gap[0].id)
    for bad in [Decimal.zero, -1, .nan, 10_000_000_000] {
        precondition(check([], [], [record(.labor, "Labor", bad)]).first?.canAdd == false)
    }
    precondition(check([], [], [record(.scope, "  - ", 10)]).first?.canAdd == false)
}
