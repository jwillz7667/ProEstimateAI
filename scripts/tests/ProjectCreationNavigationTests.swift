import Foundation

/// Exercise the actual creation-step model without launching a simulator.
@main
struct ProjectCreationNavigationTests {
    struct Failure: Error { let message: String }
    static var checks = 0

    static func expect(_ condition: @autoclosure () -> Bool, _ message: String) throws {
        checks += 1
        if !condition() { throw Failure(message: message) }
    }

    static func checkGenerationConsent() throws {
        var manual = ProjectGenerationSelection()
        try expect(!manual.useAI && !manual.includePreview, "Manual projects start without AI or images")
        manual.includePreview = true
        try expect(!manual.includePreview, "Manual projects cannot opt into a render")
        try expect(!manual.beginSubmission(), "Manual projects must skip submission")
        manual.useAI = true
        try expect(!manual.includePreview, "Turning on AI alone requests text")
        manual.includePreview = true
        try expect(manual.includePreview, "An explicit opt-in requests an image")
        manual.useAI = false
        manual.useAI = true
        try expect(!manual.includePreview, "Re-enabling AI must not restore image consent")

        for preview in [true, false] {
            var selection = ProjectGenerationSelection()
            selection.useAI = true
            selection.includePreview = preview
            try expect(selection.beginSubmission(), "The first AI request can start")
            try expect(selection.submitted && selection.includePreview == preview, "Starting a request preserves the chosen mode")
            try expect(!selection.beginSubmission(), "Repeated taps cannot queue a second job")
            selection.useAI = false
            selection.useAI = true
            try expect(!selection.beginSubmission(), "Toggling options cannot reset a claimed submission")
        }

        let encoded = try JSONEncoder().encode(Project.sample)
        guard var payload = try JSONSerialization.jsonObject(with: encoded) as? [String: Any] else {
            throw Failure(message: "Project payload should be an object")
        }
        for stored in [nil, true, false] as [Bool?] {
            payload["ai_preview_enabled"] = stored
            let data = try JSONSerialization.data(withJSONObject: payload)
            let project = try JSONDecoder().decode(Project.self, from: data)
            try expect(project.aiPreviewEnabled == (stored ?? false), "Read legacy flags while defaulting missing flags off")
            var selection = ProjectGenerationSelection()
            selection.useAI = true
            try expect(!selection.includePreview, "Every request starts without an image regardless of project metadata")
        }
    }

    static func main() throws {
        try checkGenerationConsent()
        for type in Project.ProjectType.allCases {
            try expect(!type.requiresReferencePhoto(useAI: false, previewEnabled: true), "Manual jobs can omit photos")
            try expect(!type.requiresReferencePhoto(useAI: true, previewEnabled: false), "Text-only AI jobs can omit photos")
        }
        try expect(Project.ProjectType.kitchen.requiresReferencePhoto(useAI: true, previewEnabled: true), "Visual edits need a before photo")
        try expect(!Project.ProjectType.plumbing.requiresReferencePhoto(useAI: true, previewEnabled: true), "Service photos stay optional")
        try expect(!Project.ProjectType.lawnCare.requiresReferencePhoto(useAI: true, previewEnabled: true), "Lawn measurement does not require a photo")

        for includesLawn in [false, true] {
            let expected: [ProjectCreationStep] = includesLawn ? [.type, .photos, .lawnMap] : [.type, .photos]
            let steps = ProjectCreationStep.inputSteps(includesLawnMeasurement: includesLawn)
            try expect(steps == expected, "Creation must have only the required input pages")
            try expect(!steps.contains(.generating), "The noninteractive pipeline must not count as an input page")
            try expect(steps.count == (includesLawn ? 3 : 2), "Progress must match the selected flow")

            var forward: [ProjectCreationStep] = [.type]
            while let next = forward.last?.nextInputStep(includesLawnMeasurement: includesLawn) {
                forward.append(next)
                try expect(forward.count <= expected.count, "Forward navigation must terminate without cycling")
            }
            try expect(forward == expected, "Continue must visit the required input pages in order")
            for (index, step) in forward.enumerated() {
                try expect(step.inputPosition(includesLawnMeasurement: includesLawn) == index, "Progress must use the active input position")
            }

            var backward = [expected.last!]
            while let previous = backward.last?.previousInputStep(includesLawnMeasurement: includesLawn) {
                backward.append(previous)
                try expect(backward.count <= expected.count, "Back navigation must terminate without cycling")
            }
            try expect(backward == expected.reversed(), "Back must mirror Continue without an extra details page")
            try expect(ProjectCreationStep.type.previousInputStep(includesLawnMeasurement: includesLawn) == nil, "Back must not leave the first page")
            try expect(ProjectCreationStep.generating.inputPosition(includesLawnMeasurement: includesLawn) == nil, "Saving must not show a navigable progress position")
            try expect(ProjectCreationStep.generating.nextInputStep(includesLawnMeasurement: includesLawn) == nil, "Saving must not advance into inputs")
            try expect(ProjectCreationStep.generating.previousInputStep(includesLawnMeasurement: includesLawn) == nil, "Saving must not navigate back into editable input")
        }
        try expect(ProjectCreationStep.lawnMap.inputPosition(includesLawnMeasurement: false) == nil, "Manual and non-lawn projects must not acquire a map step")
        try expect(ProjectCreationStep.photos.nextInputStep(includesLawnMeasurement: false) == nil, "Standard projects must save from their second page")
        try expect(ProjectCreationStep.photos.nextInputStep(includesLawnMeasurement: true) == .lawnMap, "Paid lawn projects must measure before saving")
        print("PASS: \(checks) project creation checks (preview consent, retries, navigation and lawn measurement).")
    }
}
