import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Source-level regressions supplement, but do not replace, simulator tests.
const swift = (path: string) => readFileSync(resolve(process.cwd(), "../ProEstimate AI", path), "utf8");
describe("iOS generation flow safety contracts", () => {
  it("keeps the TestFlight check on device and separate from live submissions", () => {
    const settings = swift("Features/Settings/Views/SettingsView.swift");
    const check = swift("Features/Settings/Views/TestFlightAICheckView.swift");
    expect(settings).toContain("transaction.environment == .sandbox");
    expect(check).toContain("EstimateDraftRouter().draft(notes: scope");
    expect(check).not.toMatch(/APIClient|URLSession|startGeneration\(|\.request\(|LiveGenerationService\(/);
    expect(check).toMatch(/Button\("Inspect a FLUX request"\) \{\s+preview = GenerationRequestBody\([^)]*generatePreview: true/);
    expect(check).toMatch(/estimate = GenerationRequestBody\([^)]*generatePreview: false/);
  });

  it("blocks duplicate detail generation requests before async work", () => {
    const source = swift("Features/Projects/Detail/ViewModels/ProjectDetailViewModel.swift");
    for (const [name, busy, call] of [
      ["requestPreview", "isGenerating", "generationService.startGeneration("],
      ["generateAIEstimate", "isGeneratingAIEstimate", "service.createAIEstimate("],
    ]) {
      const method = source.slice(source.indexOf(`func ${name}(`)).split("\n    }")[0];
      const guard = method.indexOf("guard !isGenerating, !isGeneratingAIEstimate, !isLoading, !Task.isCancelled");
      const claim = method.indexOf(`${busy} = true`);
      expect(guard).toBeGreaterThanOrEqual(0);
      expect(guard).toBeLessThan(claim);
      expect(claim).toBeLessThan(method.indexOf("await "));
      expect(method).toContain(call);
    }
  });

  it("only sends a detail image after an explicit prompt submission, independently of stored project flags", () => {
    const section = swift("Features/Projects/Detail/Views/AIPreviewSection.swift");
    const screen = swift("Features/Projects/Detail/Views/ProjectDetailView.swift");
    const source = swift("Features/Projects/Detail/ViewModels/ProjectDetailViewModel.swift");
    expect(section.match(/onGenerate\(/g)).toHaveLength(1);
    expect(section).toMatch(/guard activePromptEditor != nil else \{ return \}\s+activePromptEditor = nil\s+onGenerate\(submitted\)/);
    expect(screen.match(/viewModel\.requestPreview\(/g)).toHaveLength(1);
    expect(screen).not.toMatch(/autoGenerate|aiPreviewEnabled/);
    expect(source.match(/generationService\.startGeneration\(/g)).toHaveLength(1);
    expect(source).toMatch(/generatePreview: true,\s+imageOnly: true/);
    expect(source).not.toContain("aiPreviewEnabled");
  });
  it("keeps text-only completions out of the image pager and observes status changes", () => {
    const source = swift("Features/Projects/Detail/Views/AIPreviewSection.swift");
    expect(source).toContain("$0.status == .completed && $0.previewURL != nil");
    expect(source).toContain(".onChange(of: completedGenerations.map(\\.id))");
    expect(source).toContain("min(selectedGenerationIndex, max(0, ids.count - 1))");
  });
  it("requires successful uploads before spending a generation credit", () => {
    const source = swift("Features/Projects/Creation/ViewModels/ProjectCreationViewModel.swift");
    expect(source).toContain("private func uploadPhotos(projectId: String) async throws");
    expect(source).toContain("guard !uploadedPhotoIndices.contains(index) else { continue }");
    expect(source).toContain("uploadedPhotoIndices.insert(index)");
    const finish = source.slice(source.indexOf("private func finishCreation("));
    const upload = finish.indexOf("try await uploadPhotos(projectId: project.id)");
    const manualExit = finish.indexOf("guard shouldGenerateAI else");
    const claim = finish.indexOf("generationSelection.beginSubmission()");
    expect(upload).toBeGreaterThanOrEqual(0);
    expect(upload).toBeLessThan(manualExit);
    expect(finish.slice(upload, manualExit)).toMatch(/catch \{[\s\S]*?pipelineStage = \.failed\(message\)\s+return/);
    expect(manualExit).toBeLessThan(claim);
    expect(claim).toBeLessThan(finish.indexOf("generationService.startGeneration("));
    expect(source.match(/generationService\.startGeneration\(/g)).toHaveLength(1);
    expect(finish).toMatch(/generatePreview: includePreview,\s+imageOnly: false/);
    expect(source).not.toContain("photo upload failed silently");
  });
  it("resumes timed-out existing jobs rather than automatically creating a second one", () => {
    const source = swift("Features/Projects/Creation/ViewModels/ProjectCreationViewModel.swift");
    const retry = source.slice(source.indexOf("func retryGeneration()"));
    expect(source).toContain("!generationSelection.submitted || pendingGeneration?.isInProgress == true");
    expect(retry).toContain("guard case .failed = pipelineStage, canRetryPipeline, !Task.isCancelled else { return }");
    expect(retry).toContain("if let pendingGeneration, pendingGeneration.isInProgress");
    const resume = retry.indexOf("await pollGeneration(initial: pendingGeneration)");
    expect(resume).toBeGreaterThanOrEqual(0);
    expect(resume).toBeLessThan(retry.indexOf("await finishCreation(project: project)"));
    expect(retry).not.toContain("generationService.startGeneration(");
    expect(source).toMatch(/if includePreview \{\s+await pollMaterials\(generationId: generation.id\)\s+\} else \{\s+pipelineStage = \.completed/);
  });
});
