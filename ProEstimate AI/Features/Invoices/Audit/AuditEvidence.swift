import Foundation

/// Private, user-confirmed evidence. An approval records the contractor's
/// attestation. It never changes an estimate, proposal or client approval.
struct AuditEvidence: Codable, Identifiable, Hashable, Sendable {
    enum Kind: String, Codable, CaseIterable, Sendable {
        case receipt, labor, changeOrder, scope
    }

    var id: UUID = UUID()
    var kind: Kind
    var name: String
    var amount: Decimal
    var reference: String
    var approved: Bool
    var image: Data?
}

struct AuditNotebook: Codable {
    enum Decision: String, Codable, CaseIterable {
        case covered, returned, needsApproval, intentional
    }

    var evidence: [AuditEvidence] = []
    var decisions: [String: Decision] = [:]
    var selectedEstimateID: String?
    var revision: UUID?
}

/// Local only. Separate user, company and invoice paths, no file names supplied
/// by customers, no backups, and no source documents in outbound invoice notes.
struct AuditNotebookStore {
    private let directory: URL
    private let file: URL

    private static func component(_ id: String) -> String {
        Data(id.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_")
    }

    private static func userDirectory(_ userID: String, root: URL) -> URL {
        root.appendingPathComponent("InvoiceReviews-v1", isDirectory: true)
            .appendingPathComponent(component(userID), isDirectory: true)
    }

    init(userID: String, companyID: String, invoiceID: String,
         root: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]) {
        directory = Self.userDirectory(userID, root: root)
            .appendingPathComponent(Self.component(companyID), isDirectory: true)
        file = directory.appendingPathComponent(Self.component(invoiceID) + ".plist")
    }

    func read() throws -> AuditNotebook {
        do {
            return try PropertyListDecoder().decode(AuditNotebook.self, from: Data(contentsOf: file))
        } catch CocoaError.fileReadNoSuchFile {
            return AuditNotebook()
        }
    }

    /// Called on the main actor, serializing read/compare/write across windows.
    /// Only publish the new state to the view after the atomic write succeeds.
    func write(_ next: AuditNotebook) throws -> AuditNotebook {
        if try read().revision != next.revision {
            throw CocoaError(.fileWriteFileExists)
        }
        var saved = next
        saved.revision = UUID()
        var folder = directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        #if os(iOS)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        #endif
        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        let bytes = try encoder.encode(saved)
        #if os(iOS)
        try bytes.write(to: file, options: [.atomic, .completeFileProtection])
        #else
        try bytes.write(to: file, options: .atomic)
        #endif
        return saved
    }

    func erase() throws {
        if FileManager.default.fileExists(atPath: file.path) {
            try FileManager.default.removeItem(at: file)
        }
    }

    static func eraseUser(_ id: String, root: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]) throws {
        let folder = userDirectory(id, root: root)
        if FileManager.default.fileExists(atPath: folder.path) {
            try FileManager.default.removeItem(at: folder)
        }
    }
}
