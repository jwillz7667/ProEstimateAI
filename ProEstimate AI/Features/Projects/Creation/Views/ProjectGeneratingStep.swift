import SwiftUI

/// Show the current pipeline stage. Text-only jobs never display a preview step.
struct ProjectGeneratingStep: View {
    @Bindable var viewModel: ProjectCreationViewModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Fires when the generation pipeline completes (or the user opts to
    /// open the project anyway after a soft failure). Carries the
    /// project id so the wizard host can navigate to the detail screen.
    var onCompleted: ((_ projectId: String) -> Void)?

    @State private var ringRotation: Double = 0

    var body: some View {
        ScrollView {
            VStack(spacing: SpacingTokens.lg) {
                hero

                if case let .failed(message) = viewModel.pipelineStage {
                    failureSection(message: message)
                } else {
                    progressChecklist.padding(.top, SpacingTokens.xs)
                }
            }
            .padding(.horizontal, SpacingTokens.lg)
            .padding(.vertical, SpacingTokens.xl)
            .frame(maxWidth: .infinity)
        }
        .scrollIndicators(.hidden)
        .task {
            // Pipeline runner. The view model's stage starts at `.idle`;
            // the wizard only routes us in after the user taps Create.
            if viewModel.pipelineStage == .idle {
                await viewModel.runCreationPipeline()
            }
        }
        .onAppear {
            if !reduceMotion {
                withAnimation(.linear(duration: 1.4).repeatForever(autoreverses: false)) {
                    ringRotation = 360
                }
            }
        }
        .transaction { transaction in
            if reduceMotion { transaction.animation = nil; transaction.disablesAnimations = true }
        }
        .onChange(of: viewModel.pipelineStage) { _, newValue in
            if newValue == .completed, let project = viewModel.createdProject {
                onCompleted?(project.id)
            }
        }
    }

    // MARK: - Hero

    private var hero: some View {
        VStack(spacing: SpacingTokens.md) {
            heroMedallion

            VStack(spacing: SpacingTokens.xxs) {
                Text(heroTitle)
                    .font(TypographyTokens.title2)
                    .foregroundStyle(ColorTokens.primaryText)
                    .multilineTextAlignment(.center)

                if !isFailed && !isComplete {
                    Text("Stay on this screen while your project is saved.")
                        .font(TypographyTokens.subheadline)
                        .foregroundStyle(ColorTokens.secondaryText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private var heroMedallion: some View {
        ZStack {
            // Continuously rotating arc — reads as a spinner without
            // looking like a generic system ProgressView.
            if !isFailed && !isComplete {
                Circle()
                    .trim(from: 0.0, to: 0.7)
                    .stroke(
                        LinearGradient(
                            colors: [
                                ColorTokens.primaryOrange,
                                ColorTokens.primaryOrange.opacity(0.0),
                            ],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        style: StrokeStyle(lineWidth: 4, lineCap: .round)
                    )
                    .frame(width: 122, height: 122)
                    .rotationEffect(.degrees(ringRotation))
            }

            // Filled medallion (matches the brand aesthetic of the
            // dashboard's New Project banner).
            Circle()
                .fill(
                    LinearGradient(
                        colors: [
                            ColorTokens.primaryOrange,
                            ColorTokens.primaryOrange.opacity(0.75),
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
                .frame(width: 96, height: 96)
                .shadow(color: ColorTokens.primaryOrange.opacity(0.4), radius: 18, x: 0, y: 8)

            heroSymbol
        }
        .accessibilityHidden(true)
        .frame(height: 130) // reserve space so the title doesn't shift
    }

    @ViewBuilder
    private var heroSymbol: some View {
        if isFailed {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 38, weight: .bold))
                .foregroundStyle(.white)
        } else if isComplete {
            Image(systemName: "checkmark")
                .font(.system(size: 42, weight: .bold))
                .foregroundStyle(.white)
        } else {
            Image(systemName: "wand.and.stars")
                .font(.system(size: 40, weight: .bold))
                .foregroundStyle(.white)
                .symbolEffect(.pulse, options: .repeating, isActive: !reduceMotion)
        }
    }

    private var heroTitle: String {
        if isFailed { return "We hit a snag" }
        if isComplete { return "All set!" }
        return "Preparing your project"
    }

    private var isFailed: Bool {
        if case .failed = viewModel.pipelineStage { return true }
        return false
    }

    private var isComplete: Bool {
        viewModel.pipelineStage == .completed
    }

    // MARK: - Progress Checklist

    private var progressChecklist: some View {
        VStack(spacing: SpacingTokens.sm) {
            ForEach(checklistItems, id: \.id) { item in
                progressRow(item)
            }
        }
        .padding(SpacingTokens.md)
        .glassCard(cornerRadius: RadiusTokens.card)
    }

    private struct ChecklistItem: Identifiable {
        let id: Int
        let title: LocalizedStringKey
        let subtitle: LocalizedStringKey
        let stageRank: Int
    }

    private var checklistItems: [ChecklistItem] {
        var steps = [
            ChecklistItem(id: 0, title: "Creating project", subtitle: "Saving project details", stageRank: 1)
        ]
        if !viewModel.selectedImageData.isEmpty {
            steps.append(ChecklistItem(id: 1, title: "Uploading photos", subtitle: "Securing your before-photos", stageRank: 2))
        }
        if viewModel.includePreview {
            steps.append(ChecklistItem(id: 2, title: "Generating preview", subtitle: "AI render of the finished space", stageRank: 4))
        }
        if viewModel.shouldGenerateAI {
            steps.append(ChecklistItem(id: 3, title: "Preparing estimate", subtitle: "Materials and labor",
                                       stageRank: viewModel.includePreview ? 5 : 4))
        }
        return steps
    }

    private func progressRow(_ item: ChecklistItem) -> some View {
        let state = state(for: item.stageRank)

        return HStack(spacing: SpacingTokens.sm) {
            stateIndicator(state)
                .frame(width: 28, height: 28)

            VStack(alignment: .leading, spacing: 2) {
                Text(item.title)
                    .font(TypographyTokens.subheadline)
                    .fontWeight(.semibold)
                    .foregroundStyle(state == .pending ? ColorTokens.tertiaryText : ColorTokens.primaryText)

                Text(item.subtitle)
                    .font(TypographyTokens.caption)
                    .foregroundStyle(ColorTokens.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer()
        }
        .padding(.vertical, SpacingTokens.xxs)
    }

    @ViewBuilder
    private func stateIndicator(_ state: RowState) -> some View {
        switch state {
        case .complete:
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 22, weight: .bold))
                .foregroundStyle(ColorTokens.success)
                .transition(.scale.combined(with: .opacity))
        case .active:
            ProgressView()
                .controlSize(.small)
                .tint(ColorTokens.primaryOrange)
        case .pending:
            Image(systemName: "circle")
                .font(.system(size: 22))
                .foregroundStyle(ColorTokens.tertiaryText)
        }
    }

    private enum RowState: Equatable {
        case pending, active, complete
    }

    private func state(for stageRank: Int) -> RowState {
        let current = viewModel.pipelineStage == .startingGeneration ? 4 : viewModel.pipelineStage.rank
        if current > stageRank { return .complete }
        if current == stageRank { return .active }
        return .pending
    }

    // MARK: - Failure Section

    private func failureSection(message: String) -> some View {
        VStack(spacing: SpacingTokens.sm) {
            HStack(alignment: .top, spacing: SpacingTokens.sm) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(ColorTokens.warning)
                Text(message)
                    .font(TypographyTokens.caption)
                    .foregroundStyle(ColorTokens.primaryText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(SpacingTokens.sm)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: RadiusTokens.small)
                    .fill(ColorTokens.warning.opacity(0.12))
                    .overlay(
                        RoundedRectangle(cornerRadius: RadiusTokens.small)
                            .stroke(ColorTokens.warning.opacity(0.35), lineWidth: 1)
                    )
            )

            VStack(spacing: SpacingTokens.xs) {
                if viewModel.canRetryPipeline {
                    PrimaryCTAButton(
                        title: viewModel.pendingGeneration == nil
                            ? String(localized: "Retry") : String(localized: "Check progress")
                    ) {
                        Task { await viewModel.retryGeneration() }
                    }
                }

                Button {
                    if let project = viewModel.createdProject {
                        onCompleted?(project.id)
                    }
                } label: {
                    Text("Open project anyway")
                        .font(TypographyTokens.callout)
                        .foregroundStyle(ColorTokens.secondaryText)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, SpacingTokens.sm)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(viewModel.createdProject == nil)
            }
        }
    }
}

// MARK: - Preview

#Preview {
    ProjectGeneratingStep(viewModel: ProjectCreationViewModel())
}
