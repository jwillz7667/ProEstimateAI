import Foundation

// MARK: - Project Creation Request

/// The payload sent to the backend when creating a new project.
/// Images are uploaded separately via multipart form data; this struct
/// carries the metadata for the project creation endpoint.
struct ProjectCreationRequest: Codable, Sendable {
    let title: String
    let projectType: Project.ProjectType
    let clientId: String?
    let description: String?
    let budgetMin: Decimal?
    let budgetMax: Decimal?
    /// Optional. `nil` means "Auto" — backend persists null and uses
    /// tier-neutral defaults. When set, the backend enforces tier price
    /// floors/ceilings on materials and labor.
    let qualityTier: Project.QualityTier?
    let squareFootage: Decimal?
    let dimensions: String?
    let language: String?
    /// Legacy project metadata. Creation sends false, editing omits it.
    /// A preview is authorized only on its individual generation request.
    let aiPreviewEnabled: Bool?
    // Recurring contract terms — only sent for projects the wizard
    // configured as recurring (LAWN_CARE today). All optional so a
    // standard install bid carries the keys as null and the backend
    // takes its `is_recurring=false` default.
    let isRecurring: Bool?
    let recurrenceFrequency: String?
    let visitsPerMonth: Decimal?
    let contractMonths: Int?
    let recurrenceStartDate: Date?

    enum CodingKeys: String, CodingKey {
        case title
        case projectType = "project_type"
        case clientId = "client_id"
        case description
        case budgetMin = "budget_min"
        case budgetMax = "budget_max"
        case qualityTier = "quality_tier"
        case squareFootage = "square_footage"
        case dimensions
        case language
        case aiPreviewEnabled = "ai_preview_enabled"
        case isRecurring = "is_recurring"
        case recurrenceFrequency = "recurrence_frequency"
        case visitsPerMonth = "visits_per_month"
        case contractMonths = "contract_months"
        case recurrenceStartDate = "recurrence_start_date"
    }

    /// This is a complete metadata snapshot. Encode nullable fields as null
    /// so clearing an edit removes the old server value. Boolean defaults
    /// remain omitted when the creation wizard has not overridden them.
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(title, forKey: .title)
        try c.encode(projectType, forKey: .projectType)
        try c.encode(clientId, forKey: .clientId)
        try c.encode(description, forKey: .description)
        try c.encode(budgetMin, forKey: .budgetMin)
        try c.encode(budgetMax, forKey: .budgetMax)
        if let tier = qualityTier {
            try c.encode(tier, forKey: .qualityTier)
        } else {
            try c.encodeNil(forKey: .qualityTier)
        }
        try c.encode(squareFootage, forKey: .squareFootage)
        try c.encode(dimensions, forKey: .dimensions)
        try c.encode(language, forKey: .language)
        try c.encodeIfPresent(aiPreviewEnabled, forKey: .aiPreviewEnabled)
        try c.encodeIfPresent(isRecurring, forKey: .isRecurring)
        try c.encode(recurrenceFrequency, forKey: .recurrenceFrequency)
        try c.encode(visitsPerMonth, forKey: .visitsPerMonth)
        try c.encode(contractMonths, forKey: .contractMonths)
        try c.encode(recurrenceStartDate, forKey: .recurrenceStartDate)
    }
}

/// The creation wizard owns one operation. A stored company or project
/// preference never authorizes an image. Once a request starts, only its
/// status can be retried, even if its response was lost.
struct ProjectGenerationSelection: Sendable {
    var useAI = false {
        didSet { if !useAI { wantsPreview = false } }
    }
    private var wantsPreview = false
    private(set) var submitted = false

    var includePreview: Bool {
        get { useAI && wantsPreview }
        set { wantsPreview = useAI && newValue }
    }

    mutating func beginSubmission() -> Bool {
        guard useAI, !submitted else { return false }
        submitted = true
        return true
    }
}

// MARK: - Numeric Form Input

/// Decimal(string:) accepts numeric prefixes such as "250 sq ft". Validate
/// the entire input first so a typo cannot silently alter a project or payment.
enum DecimalFormInput {
    static func parse(_ text: String, locale: Locale = .current) -> Decimal? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let separator = locale.decimalSeparator ?? "."
        let allowedSeparator = separator == "," ? "[.,]" : "\\."
        let pattern = "^(?:[0-9]+(?:\(allowedSeparator)[0-9]*)?|\(allowedSeparator)[0-9]+)$"
        guard trimmed.range(of: pattern, options: .regularExpression) != nil else { return nil }
        let normalized = separator == "," ? trimmed.replacingOccurrences(of: ",", with: ".") : trimmed
        guard let value = Decimal(string: normalized, locale: Locale(identifier: "en_US_POSIX")),
              !value.isNaN else { return nil }
        return value
    }

    static func validationMessage(for text: String, field: String) -> String? {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return parse(text) == nil ? "Enter a valid nonnegative number for \(field)." : nil
    }

    static func budgetValidationMessage(minimum: String, maximum: String) -> String? {
        if let error = validationMessage(for: minimum, field: "the minimum budget") { return error }
        if let error = validationMessage(for: maximum, field: "the maximum budget") { return error }
        if let min = parse(minimum), let max = parse(maximum), min > max {
            return "The maximum budget must be at least the minimum budget."
        }
        return nil
    }
}

// MARK: - Project Status Filter

/// Filter options for the project list segmented control.
enum ProjectStatusFilter: String, CaseIterable, Identifiable, Sendable {
    case all
    case active
    case completed
    case archived

    var id: String {
        rawValue
    }

    var title: String {
        switch self {
        case .all: "All"
        case .active: "Active"
        case .completed: "Completed"
        case .archived: "Archived"
        }
    }

    /// Returns which project statuses belong to this filter bucket.
    var matchingStatuses: [Project.Status] {
        switch self {
        case .all:
            return Project.Status.allCases
        case .active:
            return [
                .draft,
                .photosUploaded,
                .generating,
                .generationComplete,
                .estimateCreated,
                .proposalSent,
                .approved,
                .declined,
                .invoiced,
            ]
        case .completed:
            return [.completed]
        case .archived:
            return [.archived]
        }
    }
}

// MARK: - Creation Step

/// Steps in the project creation flow.
///
/// Standard projects need two input pages: project setup, then photos/notes.
/// Optional estimate context stays on the second page. Paid lawn-care
/// projects add measurement before the save/generation pipeline.
///
/// `generating` is a non-interactive loading state — it sits at the
/// end of the enum and is excluded from the navigable count for both
/// flows.
enum ProjectCreationStep: Int, CaseIterable, Sendable {
    case type = 0
    case photos = 1
    case lawnMap = 2
    case generating = 3

    static func inputSteps(includesLawnMeasurement: Bool) -> [Self] {
        includesLawnMeasurement ? [.type, .photos, .lawnMap] : [.type, .photos]
    }

    func inputPosition(includesLawnMeasurement: Bool) -> Int? {
        Self.inputSteps(includesLawnMeasurement: includesLawnMeasurement).firstIndex(of: self)
    }

    func nextInputStep(includesLawnMeasurement: Bool) -> Self? {
        let steps = Self.inputSteps(includesLawnMeasurement: includesLawnMeasurement)
        guard let index = steps.firstIndex(of: self), steps.indices.contains(index + 1) else { return nil }
        return steps[index + 1]
    }

    func previousInputStep(includesLawnMeasurement: Bool) -> Self? {
        let steps = Self.inputSteps(includesLawnMeasurement: includesLawnMeasurement)
        guard let index = steps.firstIndex(of: self), index > 0 else { return nil }
        return steps[index - 1]
    }

    var title: String {
        switch self {
        case .type: "New Project"
        case .photos: "Photos & Notes"
        case .lawnMap: "Measure Lawn"
        case .generating: "Generating"
        }
    }
}

// NOTE: ActivityLogEntry is defined in Core/Models/ActivityLogEntry.swift
