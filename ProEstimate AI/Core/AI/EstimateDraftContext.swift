import Foundation

extension EstimateDraftRouter {
    /// Include the saved scope and quantities without copying company contacts,
    /// asset URLs, location coordinates or customer IDs into model prompts.
    @MainActor
    func draft(for project: Project, prompt: String? = nil, materials: [MaterialSpec] = []) async throws -> DeviceEstimateDraft? {
        var lines = [
            "Job: \(project.title)", "Trade: \(project.projectType.rawValue)",
            "Tier: \(project.qualityTier?.rawValue ?? "standard")"
        ]
        if let scope = project.description { lines.append("Scope: \(scope)") }
        if let prompt, prompt != project.description { lines.append("Instructions for the job: \(prompt)") }
        if let area = project.squareFootage { lines.append("Area in sq ft: \(area)") }
        if let dimensions = project.dimensions { lines.append("Dimensions: \(dimensions)") }
        if let lawn = project.lawnAreaSqFt { lines.append("Lawn sq ft: \(lawn)") }
        if let roof = project.roofAreaSqFt { lines.append("Roof sq ft: \(roof)") }
        if project.isRecurring {
            lines.append("Recurring job, estimate one visit")
            if let frequency = project.recurrenceFrequency { lines.append("Frequency: \(frequency.rawValue)") }
            if let visits = project.visitsPerMonth { lines.append("Visits per month: \(visits)") }
            if let months = project.contractMonths { lines.append("Months: \(months)") }
        }
        for material in materials {
            let quantity = material.quantity.map { String($0) } ?? ""
            lines.append("Selected: \(material.name) \(quantity) \(material.unit ?? "")")
        }
        do {
            let local = try await draft(notes: lines.joined(separator: "\n"), language: project.language ?? Locale.current.identifier)
            if let local { return local }
            try Task.checkCancellation()
            guard let consent, await consent.request() else {
                try Task.checkCancellation()
                throw APIError.validation(fields: ["scope": [
                    String(localized: "No estimate was requested from DeepSeek. You can create a manual estimate.")
                ]])
            }
            try Task.checkCancellation()
            return nil
        } catch DeviceDraftError.refused {
            throw APIError.validation(fields: ["scope": [
                String(localized: "Apple Intelligence declined this request. Revise the scope or create a manual estimate.")
            ]])
        }
    }
}
