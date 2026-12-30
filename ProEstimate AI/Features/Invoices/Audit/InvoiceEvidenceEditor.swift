import AVFoundation
import CoreFoundation
import CoreGraphics
import Foundation
import ImageIO
import Observation
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import Vision

/// Editing is isolated from the invoice. Only the explicit Save action
/// forwards a copy to the audit, and OCR never supplies client approval.
struct InvoiceEvidenceEditor: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @State private var form: AuditEvidenceForm
    @State private var selectedPhoto: PhotosPickerItem?
    @State private var showCamera = false
    @State private var showImporter = false
    @State private var showImage = false
    @State private var confirmRemoval = false
    @State private var failedSave = false
    private let currencyCode: String
    private let onSave: (AuditEvidence) -> Bool

    init(
        existing: AuditEvidence?,
        initialKind: AuditEvidence.Kind,
        currencyCode: String,
        onSave: @escaping (AuditEvidence) -> Bool
    ) {
        _form = State(initialValue: AuditEvidenceForm(existing: existing, initialKind: initialKind))
        self.currencyCode = currencyCode
        self.onSave = onSave
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Evidence type", selection: $form.kind) {
                        Text("Receipt").tag(AuditEvidence.Kind.receipt)
                        Text("Labor").tag(AuditEvidence.Kind.labor)
                        Text("Change order").tag(AuditEvidence.Kind.changeOrder)
                        Text("Scope item").tag(AuditEvidence.Kind.scope)
                    }
                    .onChange(of: form.kind) { _, _ in form.approved = false }
                } footer: {
                    Text("Saving this record does not change the invoice. A cost alone does not establish a billable charge.")
                }
                attachmentSection
                if let suggestions = form.suggestions, !suggestions.isEmpty {
                    suggestionsSection(suggestions)
                }
                detailsSection
                Section {
                    Toggle("Approved by the client", isOn: $form.approved)
                } footer: {
                    Text("Leave this off to save a pending item. Only confirm approval when the client has agreed to this work and price.")
                }
            }
            .navigationTitle(form.isEditing ? Text("Edit evidence") : Text("Add evidence"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        guard let evidence = form.evidence else { return }
                        if onSave(evidence) { dismiss() } else { failedSave = true }
                    }
                    .disabled(form.evidence == nil || form.reading)
                }
            }
            .alert("Couldn’t save evidence", isPresented: $failedSave) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("Try removing the attachment or freeing space. If another window changed these records, cancel and refresh the review.")
            }
            .fullScreenCover(isPresented: $showCamera) {
                CameraView { image in
                    guard let data = image.jpegData(compressionQuality: 0.92) else {
                        form.problem = .unreadable
                        return
                    }
                    Task { await form.read(.camera(data)) }
                }
                .ignoresSafeArea()
            }
            .fullScreenCover(isPresented: $showImage) {
                if let image = form.preview {
                    AuditImageViewer(image: image)
                }
            }
            .fileImporter(isPresented: $showImporter, allowedContentTypes: [.image, .pdf]) { result in
                switch result {
                case .success(let url):
                    Task { await form.read(.file(url)) }
                case .failure(let error):
                    if (error as? CocoaError)?.code != .userCancelled { form.problem = .unreadable }
                }
            }
            .onChange(of: selectedPhoto) { _, item in
                guard let item else { return }
                selectedPhoto = nil
                Task { await form.read(.photo(item)) }
            }
        }
    }

    private var detailsSection: some View {
        Section {
            TextField("Item or work description", text: $form.name, axis: .vertical)
                .lineLimit(1...4)
            HStack {
                TextField("Pretax amount", text: $form.amountText)
                    .keyboardType(.decimalPad)
                    .font(TypographyTokens.moneySmall)
                Text(verbatim: currencyCode)
                    .font(TypographyTokens.caption)
                    .foregroundStyle(ColorTokens.secondaryText)
            }
            if !form.amountText.isEmpty && form.amount == nil {
                Text("Enter an amount above zero and below 10 billion, with up to two decimal places.")
                    .font(TypographyTokens.caption)
                    .foregroundStyle(ColorTokens.error)
            }
            TextField("Reference or note (optional)", text: $form.reference, axis: .vertical)
                .lineLimit(1...4)
            if form.textTooLong {
                Text("Keep each field within 500 characters.")
                    .font(TypographyTokens.caption)
                    .foregroundStyle(ColorTokens.error)
            }
        } header: {
            Text("Record details")
        } footer: {
            switch form.kind {
            case .receipt:
                Text("Use the pretax cost of the materials used on this job. Exclude unrelated purchases and sales tax.")
            case .labor:
                Text("Enter the total pretax labor amount. Include hours and rate in the note for reference.")
            case .changeOrder, .scope:
                Text("Enter the price of this work before tax. Use the note to identify the original scope or change request.")
            }
        }
    }

    private var attachmentSection: some View {
        Section {
            if let image = form.preview {
                Button { showImage = true } label: {
                    HStack(spacing: SpacingTokens.sm) {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFit()
                            .frame(width: SpacingTokens.massive, height: SpacingTokens.massive)
                            .accessibilityHidden(true)
                        Label("View attachment", systemImage: "arrow.up.left.and.arrow.down.right")
                            .font(TypographyTokens.subheadline)
                    }
                }
            }
            if form.reading {
                ProgressView("Reading on device…")
            } else {
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button { requestCamera() } label: {
                        Label("Take photo", systemImage: "camera")
                    }
                }
                PhotosPicker(selection: $selectedPhoto, matching: .images) {
                    Label("Choose photo", systemImage: "photo")
                }
                Button { showImporter = true } label: {
                    Label("Import image or PDF", systemImage: "folder")
                }
                if form.image != nil {
                    Button(role: .destructive) { confirmRemoval = true } label: {
                        Label("Remove attachment", systemImage: "trash")
                    }
                    .confirmationDialog("Remove the attachment?", isPresented: $confirmRemoval, titleVisibility: .visible) {
                        Button("Remove", role: .destructive) { form.removeImage() }
                        Button("Cancel", role: .cancel) {}
                    }
                }
                if let issue = form.problem {
                    issue.message
                        .font(TypographyTokens.footnote)
                        .foregroundStyle(ColorTokens.error)
                } else if form.suggestions?.isEmpty == true {
                    Text("No fields recognized. The image is attached. Enter details manually.")
                        .font(TypographyTokens.footnote)
                        .foregroundStyle(ColorTokens.secondaryText)
                }
            }
        } header: {
            Text("Private attachment (optional)")
        } footer: {
            Text("Choose one image or PDF up to 25 MB. Only a reduced image of the first page is kept. A new attachment replaces the previous one.")
        }
    }

    private func suggestionsSection(_ suggestions: AuditReceiptSuggestion) -> some View {
        Section {
            if let name = suggestions.name {
                suggestion("Name", value: name) { form.name = name }
            }
            if let amount = suggestions.amount {
                suggestion("Pretax amount", value: amount.formatted(.currency(code: currencyCode).locale(locale))) {
                    form.amountText = AuditEvidenceForm.input(amount)
                }
            }
            if let reference = suggestions.reference {
                suggestion("Reference", value: reference) { form.reference = reference }
            }
            Button("Dismiss suggestions") { form.suggestions = nil }
                .font(TypographyTokens.footnote)
        } header: {
            Text("Read from attachment")
        } footer: {
            Text("Tap a suggestion to fill that field. Verify the description, currency and pretax amount before saving.")
        }
    }

    private func suggestion(_ label: LocalizedStringKey, value: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: SpacingTokens.sm) {
                VStack(alignment: .leading, spacing: SpacingTokens.xxs) {
                    Text(label).font(TypographyTokens.caption).foregroundStyle(ColorTokens.secondaryText)
                    Text(verbatim: value).font(TypographyTokens.bodyEmphasized).foregroundStyle(ColorTokens.primaryText)
                }
                Spacer()
                Image(systemName: "arrow.down.to.line").accessibilityHidden(true)
            }
        }
        .accessibilityHint("Use this value in the record")
    }

    private func requestCamera() {
        Task {
            if await AVCaptureDevice.requestAccess(for: .video) {
                showCamera = true
            } else {
                form.problem = .cameraDenied
            }
        }
    }
}

@MainActor
@Observable
private final class AuditEvidenceForm {
    enum Source {
        case photo(PhotosPickerItem)
        case file(URL)
        case camera(Data)
    }

    let isEditing: Bool
    private let id: UUID
    var kind: AuditEvidence.Kind
    var name: String {
        didSet { if name != oldValue { approved = false } }
    }
    var amountText: String {
        didSet { if amountText != oldValue { approved = false } }
    }
    var reference: String
    var approved: Bool
    private(set) var image: Data?
    private(set) var preview: UIImage?
    private(set) var reading = false
    var suggestions: AuditReceiptSuggestion?
    var problem: AuditDocumentProblem?

    init(existing: AuditEvidence?, initialKind: AuditEvidence.Kind) {
        isEditing = existing != nil
        id = existing?.id ?? UUID()
        kind = existing?.kind ?? initialKind
        name = existing?.name ?? ""
        amountText = existing.map { Self.input($0.amount) } ?? ""
        reference = existing?.reference ?? ""
        approved = existing?.approved ?? false
        image = existing?.image
        preview = existing?.image.flatMap { UIImage(data: $0) }
    }

    static func input(_ amount: Decimal) -> String {
        NSDecimalNumber(decimal: amount).stringValue
            .replacingOccurrences(of: ".", with: Locale.current.decimalSeparator ?? ".")
    }

    var textTooLong: Bool { name.utf16.count > 500 || reference.utf16.count > 500 }
    var amount: Decimal? {
        guard amountText.utf16.count <= 24, let value = DecimalFormInput.parse(amountText),
              value > 0, value < 10_000_000_000 else { return nil }
        var original = value
        var rounded = Decimal()
        NSDecimalRound(&rounded, &original, 2, .plain)
        return rounded == value ? value : nil
    }

    var evidence: AuditEvidence? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !textTooLong, let amount else { return nil }
        return AuditEvidence(
            id: id, kind: kind, name: trimmed, amount: amount,
            reference: reference.trimmingCharacters(in: .whitespacesAndNewlines),
            approved: approved, image: image
        )
    }

    func removeImage() {
        image = nil
        preview = nil
        suggestions = nil
        problem = nil
    }

    func read(_ source: Source) async {
        guard !reading else { return }
        reading = true
        problem = nil
        suggestions = nil
        defer { reading = false }
        do {
            let scanner = AuditDocumentReader()
            let result: (image: Data, rows: [String])
            switch source {
            case .photo(let item):
                guard let data = try await item.loadTransferable(type: Data.self) else {
                    throw AuditDocumentProblem.unreadable
                }
                result = try await scanner.read(data)
            case .camera(let data):
                result = try await scanner.read(data)
            case .file(let url):
                result = try await scanner.readFile(url)
            }
            guard let thumbnail = UIImage(data: result.image) else { throw AuditDocumentProblem.unreadable }
            image = result.image
            preview = thumbnail
            suggestions = AuditReceiptParser.parse(result.rows)
        } catch {
            problem = (error as? AuditDocumentProblem) ?? .unreadable
        }
    }
}

private enum AuditDocumentProblem: Error, Sendable {
    case cameraDenied, tooLarge, unreadable

    @MainActor var message: Text {
        switch self {
        case .cameraDenied: Text("Allow camera access in Settings, choose a photo or enter details manually.")
        case .tooLarge: Text("Choose a smaller file or take a closer photo of the relevant section.")
        case .unreadable: Text("Unable to use this file. Try an unlocked PDF or a clear photo.")
        }
    }
}

/// Keep file I/O, rasterization, compression and Vision off the UI actor. Only
/// the rendered pixels cross into the audit, without source EXIF or PDF data.
private actor AuditDocumentReader {
    private let maxFileBytes = 25_000_000
    private let maxImageBytes = 1_000_000

    func readFile(_ url: URL) throws -> (image: Data, rows: [String]) {
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        guard let data = try file.read(upToCount: maxFileBytes + 1) else {
            throw AuditDocumentProblem.unreadable
        }
        return try read(data)
    }

    func read(_ data: Data) throws -> (image: Data, rows: [String]) {
        guard data.count <= maxFileBytes else { throw AuditDocumentProblem.tooLarge }
        let isPDF = data.starts(with: "%PDF-".utf8)
        for edge in [2000, 1400, 960] {
            let image = try isPDF ? pdfPage(data, edge: edge) : photo(data, edge: edge)
            if let jpeg = compressed(image) {
                return (jpeg, recognize(image))
            }
        }
        throw AuditDocumentProblem.tooLarge
    }

    private func photo(_ data: Data, edge: Int) throws -> CGImage {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: edge
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            throw AuditDocumentProblem.unreadable
        }
        return image
    }

    private func pdfPage(_ data: Data, edge: Int) throws -> CGImage {
        guard let provider = CGDataProvider(data: data as CFData),
              let document = CGPDFDocument(provider), document.isUnlocked,
              let page = document.page(at: 1) else { throw AuditDocumentProblem.unreadable }
        let box = page.getBoxRect(.cropBox)
        guard box.width.isFinite, box.height.isFinite, box.width > 0, box.height > 0 else {
            throw AuditDocumentProblem.unreadable
        }
        let rotated = page.rotationAngle % 180 != 0
        let longest = max(box.width, box.height)
        let width = max(1, Int((rotated ? box.height : box.width) / longest * CGFloat(edge)))
        let height = max(1, Int((rotated ? box.width : box.height) / longest * CGFloat(edge)))
        guard let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ) else { throw AuditDocumentProblem.unreadable }
        let rect = CGRect(x: 0, y: 0, width: width, height: height)
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(rect)
        context.concatenate(page.getDrawingTransform(.cropBox, rect: rect, rotate: 0, preserveAspectRatio: true))
        context.drawPDFPage(page)
        guard let image = context.makeImage() else { throw AuditDocumentProblem.unreadable }
        return image
    }

    private func compressed(_ image: CGImage) -> Data? {
        for quality in [0.85, 0.65, 0.45] {
            guard let output = CFDataCreateMutable(nil, 0),
                  let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else {
                return nil
            }
            let options = [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
            CGImageDestinationAddImage(destination, image, options)
            if CGImageDestinationFinalize(destination), CFDataGetLength(output) <= maxImageBytes {
                return output as Data
            }
        }
        return nil
    }

    private func recognize(_ image: CGImage) -> [String] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["en-US", "es-ES"]
        request.usesLanguageCorrection = false
        let handler = VNImageRequestHandler(cgImage: image, options: [:])
        do { try handler.perform([request]) } catch { return [] }

        // Retail receipts often put the label and amount in separate columns.
        // Reassemble only observations sharing a baseline before parsing.
        let observations = (request.results ?? []).sorted { $0.boundingBox.midY > $1.boundingBox.midY }
        var rows: [[VNRecognizedTextObservation]] = []
        for item in observations.prefix(500) {
            if let anchor = rows.last?.first?.boundingBox,
               abs(anchor.midY - item.boundingBox.midY) < 0.5 * min(anchor.height, item.boundingBox.height) {
                rows[rows.count - 1].append(item)
            } else {
                rows.append([item])
            }
        }
        return rows.map { row in
            row.sorted { $0.boundingBox.minX < $1.boundingBox.minX }
                .compactMap { $0.topCandidates(1).first?.string }
                .joined(separator: " ")
        }
    }
}

private struct AuditImageViewer: View {
    let image: UIImage
    @Environment(\.dismiss) private var dismiss
    @State private var zoom: CGFloat = 1
    @GestureState private var pinch: CGFloat = 1

    var body: some View {
        NavigationStack {
            GeometryReader { frame in
                let scale = min(6, max(1, zoom * pinch))
                ScrollView([.horizontal, .vertical]) {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFit()
                        .frame(width: frame.size.width * scale, height: frame.size.height * scale)
                        .accessibilityLabel("Evidence image")
                        .onTapGesture(count: 2) { zoom = zoom == 1 ? 2.5 : 1 }
                }
                .simultaneousGesture(
                    MagnifyGesture()
                        .updating($pinch) { value, state, _ in state = value.magnification }
                        .onEnded { value in zoom = min(6, max(1, zoom * value.magnification)) }
                )
            }
            .navigationTitle("Private attachment")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { zoom = zoom == 1 ? 2.5 : 1 } label: {
                        Label("Toggle zoom", systemImage: zoom == 1 ? "plus.magnifyingglass" : "minus.magnifyingglass")
                    }
                }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}
