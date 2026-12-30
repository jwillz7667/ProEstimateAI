import Foundation
import SwiftUI
import UIKit

/// Opened from the same detail screen for both estimate conversion and the
/// Invoices tab. The parent reloads on dismissal, including after a conflict.
struct InvoiceAuditView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @State private var model: InvoiceAuditViewModel
    @State private var editor: Editor?
    @State private var choosing = false
    @State private var confirmation: Confirmation?
    @State private var selectedImage: AuditEvidence?
    @State private var showReviewed = false
    @State private var showLines = false
    private let onUpdate: (Invoice) -> Void

    private struct Editor: Identifiable {
        let kind: AuditEvidence.Kind
        let existing: AuditEvidence?
        let id = UUID()
    }

    private enum Confirmation: Identifiable {
        case add(AuditFinding)
        case remove(AuditFinding?, InvoiceLineItem)
        case discard(AuditEvidence)
        case send
        var id: String {
            switch self {
            case .add(let item): "add-" + item.id
            case .remove(_, let line): "remove-" + line.id
            case .discard(let item): "delete-" + item.id.uuidString
            case .send: "send"
            }
        }
    }

    init(invoice: Invoice, userID: String, onUpdate: @escaping (Invoice) -> Void) {
        _model = State(initialValue: InvoiceAuditViewModel(invoice: invoice, userID: userID, service: LiveInvoiceAuditService()))
        self.onUpdate = onUpdate
    }

    private var spanish: Bool { locale.language.languageCode?.identifier == "es" }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: SpacingTokens.md) {
                    if let issue = model.problem { warning(issue) }
                    if let snapshot = model.snapshot, !model.needsRefresh {
                        summary(snapshot)
                        sources(snapshot)
                        if !model.open.isEmpty {
                            Text("Needs review").font(TypographyTokens.title3)
                            ForEach(model.open) { issue in findingCard(issue) }
                        }
                        if !model.reviewed.isEmpty {
                            DisclosureGroup("Reviewed items", isExpanded: $showReviewed) {
                                ForEach(model.reviewed) { issue in findingCard(issue) }
                            }
                        }
                        evidenceList
                        DisclosureGroup("Invoice lines", isExpanded: $showLines) {
                            ForEach(snapshot.lines) { item in
                                priceRow(item.name, item.lineTotal)
                            }
                        }
                        .padding(SpacingTokens.md).glassCard()
                    } else if model.isBusy {
                        ProgressView("Checking the draft…").frame(maxWidth: .infinity)
                    }
                }
                .padding(SpacingTokens.md)
                .disabled(model.isBusy)
            }
            .background(ColorTokens.background)
            .navigationTitle("Invoice review")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }.disabled(model.isBusy)
                }
                ToolbarItem(placement: .primaryAction) {
                    if model.isBusy { ProgressView() }
                    else {
                        Button("Refresh", systemImage: "arrow.clockwise") {
                            Task { await model.load(spanish: spanish) }
                        }
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                if model.canEdit {
                    PrimaryCTAButton(title: String(localized: "Send Invoice", locale: locale),
                                     icon: "paperplane.fill", isDisabled: model.isMatching) {
                        confirmation = .send
                    }
                    .padding(.horizontal, SpacingTokens.md)
                    .padding(.vertical, SpacingTokens.xs)
                    .background(.regularMaterial)
                }
            }
            .interactiveDismissDisabled(model.isBusy)
            .task { await model.load(spanish: spanish) }
            .sheet(item: $editor) { edit in
                InvoiceEvidenceEditor(existing: edit.existing, initialKind: edit.kind,
                                      currencyCode: model.currency) { model.upsert($0) }
            }
            .sheet(isPresented: $choosing) { estimatePicker }
            .sheet(item: $selectedImage) { item in
                NavigationStack {
                    if let data = item.image, let image = UIImage(data: data) {
                        ScrollView { Image(uiImage: image).resizable().scaledToFit() }
                            .navigationTitle(Text(verbatim: item.name))
                            .navigationBarTitleDisplayMode(.inline)
                            .toolbar { Button("Done") { selectedImage = nil } }
                    }
                }
            }
            .alert(item: $confirmation) { prompt in promptAlert(prompt) }
        }
    }

    private func summary(_ snapshot: AuditSnapshot) -> some View {
        VStack(alignment: .leading, spacing: SpacingTokens.sm) {
            priceRow(model.invoice.invoiceNumber, model.invoice.totalAmount)
                .font(TypographyTokens.title3)
            Divider()
            if model.isMatching {
                ProgressView("Checking similar descriptions…")
            } else if model.open.isEmpty {
                Label("No open flags in the checked records", systemImage: "checklist")
                    .font(TypographyTokens.headline)
            } else {
                HStack {
                    Label("Open flags", systemImage: "exclamationmark.triangle")
                    Spacer()
                    Text(model.open.count, format: .number)
                }
                .font(TypographyTokens.headline)
                if model.potentialAmount > 0 {
                    HStack {
                        Text("Possible missing charges")
                        Spacer()
                        price(model.potentialAmount)
                    }
                    Text("Pretax suggestions only. Check for fixed-price work, returns and overlapping receipts before billing.")
                        .font(TypographyTokens.caption).foregroundStyle(.secondary)
                }
            }
            if let added = model.lastAddition, model.canAdjust {
                Divider()
                Label("Added to draft", systemImage: "checkmark.circle")
                priceRow(added.name, added.lineTotal)
                Button("Undo last addition", role: .destructive) {
                    confirmation = .remove(nil, added)
                }
                .disabled(model.isMatching)
            }
            if !snapshot.invoice.isEditable || snapshot.invoice.amountPaid > 0 {
                Label("This invoice is locked. You can review or delete private records.", systemImage: "lock")
            }
            if !model.linesBalance {
                Label("These lines do not match the subtotal. Refresh and verify the invoice before sending. Adjustments are disabled.", systemImage: "exclamationmark.triangle")
                    .foregroundStyle(ColorTokens.error)
            }
        }
        .padding(SpacingTokens.md).glassCard()
    }

    private func sources(_ snapshot: AuditSnapshot) -> some View {
        VStack(alignment: .leading, spacing: SpacingTokens.sm) {
            Label("Comparison sources", systemImage: "doc.text.magnifyingglass")
                .font(TypographyTokens.headline)
            if let quote = snapshot.estimate {
                Text(verbatim: quote.estimateNumber + " · v" + String(quote.version))
                if quote.status == .approved {
                    Label("Approved estimate", systemImage: "checkmark.seal")
                } else {
                    Text("This estimate is not approved. Verify the scope with your client.")
                }
                if snapshot.scope.isEmpty { Text("No estimate lines to compare.") }
                else {
                    DisclosureGroup("Estimate lines") {
                        ForEach(snapshot.scope) { item in priceRow(item.name, item.lineTotal) }
                    }
                }
            } else if snapshot.scopeUnavailable {
                Text("Estimate unavailable. Only invoice lines and your saved evidence were checked.")
                    .foregroundStyle(ColorTokens.warning)
            } else {
                Text("No estimate linked. Select a project estimate or add scope items.")
            }
            if model.canEdit {
                Button("Compare another estimate") {
                    Task { choosing = await model.listEstimates() }
                }
            }
            Divider()
            if model.book.evidence.isEmpty {
                Text("Add receipts, labor and changes to check work outside the estimate.")
            }
            Text("Evidence and review decisions stay on this device. Only confirmed invoice lines appear on the client’s bill.")
                .font(TypographyTokens.caption).foregroundStyle(.secondary)
            if model.canEdit {
                Menu {
                    ForEach(AuditEvidence.Kind.allCases, id: \.self) { kind in
                        Button { editor = Editor(kind: kind, existing: nil) } label: { Text(kind.auditTitle) }
                    }
                } label: {
                    Label("Add evidence", systemImage: "plus.circle.fill")
                        .font(TypographyTokens.headline).frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
            }
        }
        .font(TypographyTokens.subheadline)
        .padding(SpacingTokens.md).glassCard()
    }

    @ViewBuilder private var evidenceList: some View {
        if !model.book.evidence.isEmpty {
            Text("Private evidence").font(TypographyTokens.title3)
            ForEach(model.book.evidence) { item in
                VStack(alignment: .leading, spacing: SpacingTokens.xs) {
                    priceRow(item.name, item.amount)
                    HStack {
                        Text(item.kind.auditTitle)
                        Spacer()
                        if item.approved {
                            Label("Approved by the client", systemImage: "checkmark.circle")
                        } else {
                            Text("Needs client approval")
                        }
                    }
                    .font(TypographyTokens.caption)
                    if !item.reference.isEmpty {
                        Text(verbatim: item.reference).font(TypographyTokens.caption).foregroundStyle(.secondary)
                    }
                    HStack(spacing: SpacingTokens.md) {
                        if item.image != nil { Button("View photo") { selectedImage = item } }
                        if model.canEdit {
                            Button("Edit") { editor = Editor(kind: item.kind, existing: item) }
                        }
                        Spacer()
                        Button("Delete", role: .destructive) { confirmation = .discard(item) }
                    }
                }
                .padding(SpacingTokens.md).glassCard()
            }
        }
    }

    private func findingCard(_ item: AuditFinding) -> some View {
        let line = model.relatedLine(for: item)
        let semantic = model.similar[item.id] != nil
        return VStack(alignment: .leading, spacing: SpacingTokens.sm) {
            Text(semantic ? AuditFinding.Kind.possibleMatch.auditTitle : item.kind.auditTitle)
                .font(TypographyTokens.inputLabel).foregroundStyle(ColorTokens.primaryOrange)
            priceRow(item.name, item.amount)
            if let record = model.book.evidence.first(where: { $0.id == item.evidenceID }) {
                HStack {
                    Text(record.kind.auditTitle)
                    if !record.reference.isEmpty { Text(verbatim: record.reference) }
                }
                if model.canEdit {
                    Button("Check source") { editor = Editor(kind: record.kind, existing: record) }
                }
            } else if let source = model.snapshot?.scope.first(where: { $0.id == item.estimateLineID }) {
                Text("Estimate line")
                priceRow(source.name, source.lineTotal)
            }
            if let line {
                (semantic ? Text("Similar wording found on device") : Text("Related invoice line"))
                    .font(TypographyTokens.caption).foregroundStyle(.secondary)
                priceRow(line.name, line.lineTotal)
                if let detail = line.description, !detail.isEmpty { Text(verbatim: detail) }
            } else if let related = item.relatedName {
                Text(verbatim: related).foregroundStyle(.secondary)
            }
            if let decision = model.book.decisions[item.id] {
                Text(decision.auditTitle).font(TypographyTokens.headline)
                if model.canEdit { Button("Reopen") { model.decide(item, nil) } }
            } else if model.canEdit {
                if model.canAdd(item) {
                    Button("Review charge") { confirmation = .add(item) }.buttonStyle(.bordered)
                }
                if let line, model.canAdjust, item.kind == .duplicate || item.kind == .pending {
                    Button("Review removal", role: .destructive) { confirmation = .remove(item, line) }
                }
                Menu {
                    ForEach(AuditNotebook.Decision.allCases, id: \.self) { decision in
                        Button { model.decide(item, decision) } label: { Text(decision.auditTitle) }
                    }
                } label: { Label("Keep invoice unchanged", systemImage: "checkmark.circle") }
            }
        }
        .font(TypographyTokens.subheadline).padding(SpacingTokens.md).glassCard()
    }

    private var estimatePicker: some View {
        NavigationStack {
            List {
                Section {
                    Button("Use original invoice estimate") { select(nil) }
                    ForEach(model.choices) { quote in
                        Button {
                            select(quote.id)
                        } label: {
                            VStack(alignment: .leading) {
                                priceRow(quote.estimateNumber + " · v" + String(quote.version), quote.totalAmount)
                                if let title = quote.title { Text(verbatim: title) }
                                if quote.status == .approved { Text("Approved estimate") }
                            }
                        }
                    }
                } footer: {
                    Text("Selection changes this comparison only. It does not relink the invoice.")
                }
            }
            .navigationTitle("Project estimates")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Cancel") { choosing = false } }
        }
    }

    private func select(_ id: String?) {
        choosing = false
        Task { await model.chooseEstimate(id) }
    }

    private func warning(_ issue: InvoiceAuditViewModel.Problem) -> some View {
        VStack(alignment: .leading, spacing: SpacingTokens.sm) {
            switch issue {
            case .changed: Text("The draft changed on another device. Refresh before reviewing again.")
            case .local: Text("Private records could not be opened or changed. Refresh to load the latest saved copy.")
            case .write: Text("The result could not be confirmed. Refresh and check the invoice before trying again.")
            case .estimates: Text("Couldn’t load project estimates. Try again.")
            case .capacity: Text("Remove an attachment before saving more photos for this invoice.")
            case .load: Text("Couldn’t verify the current draft. Check your connection and refresh.")
            }
            Button("Refresh") { Task { await model.load(spanish: spanish) } }
        }
        .padding(SpacingTokens.md).glassCard()
    }

    private func price(_ value: Decimal) -> some View {
        Text(value, format: .currency(code: model.currency)).font(TypographyTokens.moneySmall)
    }

    private func priceRow(_ label: String, _ value: Decimal) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(verbatim: label)
            Spacer(minLength: SpacingTokens.xs)
            price(value).layoutPriority(1)
        }
    }

    private func promptAlert(_ prompt: Confirmation) -> Alert {
        switch prompt {
        case .discard(let item):
            return Alert(title: Text("Delete private evidence?"),
                         message: Text("This removes the saved record and photo. Existing invoice charges stay unchanged."),
                         primaryButton: .destructive(Text("Delete")) { model.deleteEvidence(id: item.id) },
                         secondaryButton: .cancel())
        case .add(let item):
            let label = Text(verbatim: item.name + " · " + item.amount.formatted(.currency(code: model.currency)))
            return Alert(title: label, message: Text("Confirm this work and price were authorized and are not already covered. This adds one pretax line at your company’s default tax rate."),
                         primaryButton: .default(Text("Add to draft")) {
                apply(.add(name: item.name, amount: item.amount), item)
            }, secondaryButton: .cancel())
        case .remove(let issue, let line):
            let label = Text(verbatim: line.name + " · " + line.lineTotal.formatted(.currency(code: model.currency)))
            return Alert(title: label, message: Text("Remove this entire line from the draft and recalculate tax?"),
                         primaryButton: .destructive(Text("Remove line")) {
                apply(.remove(lineID: line.id), issue)
            }, secondaryButton: .cancel())
        case .send:
            let amount = model.invoice.totalAmount.formatted(.currency(code: model.currency))
            let warning = Text("Some checks are incomplete or unresolved. Sending keeps the current charges and locks this invoice.")
            return Alert(title: Text(verbatim: model.invoice.invoiceNumber + " · " + amount),
                         message: model.shouldWarn ? warning : Text("Send the current invoice and lock its charges?"),
                         primaryButton: .default(Text("Send Invoice")) { apply(.send, nil) },
                         secondaryButton: .cancel())
        }
    }

    private func apply(_ operation: AuditRequest.Operation, _ finding: AuditFinding?) {
        Task {
            if let updated = await model.apply(operation, finding: finding) {
                onUpdate(updated)
                if case .send = operation { dismiss() }
            }
        }
    }
}

private extension AuditEvidence.Kind {
    var auditTitle: LocalizedStringKey {
        switch self {
        case .receipt: "Receipt"
        case .labor: "Labor"
        case .changeOrder: "Change order"
        case .scope: "Scope item"
        }
    }
}

private extension AuditFinding.Kind {
    var auditTitle: LocalizedStringKey {
        switch self {
        case .missing: "Possible missing charge"
        case .short: "Possible shortfall"
        case .duplicate: "Possible duplicate charge"
        case .pending: "Change awaiting approval"
        case .possibleMatch: "Check for overlap"
        case .duplicateEvidence: "Possible duplicate evidence"
        case .unverified: "Verify scope or approval"
        }
    }
}

private extension AuditNotebook.Decision {
    var auditTitle: LocalizedStringKey {
        switch self {
        case .covered: "Included in agreed price"
        case .returned: "Returned or credited"
        case .needsApproval: "Needs client approval"
        case .intentional: "Intentional or not billable"
        }
    }
}
