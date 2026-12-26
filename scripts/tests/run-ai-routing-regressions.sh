#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
build_dir="$(mktemp -d "${TMPDIR:-/tmp}/proestimate-routing.XXXXXX")"
trap 'rm -rf "$build_dir"' EXIT
cd "$repo_root"
compiler=(swiftc)
if [[ "$(uname)" == Darwin ]]; then compiler=(xcrun swiftc); fi
"${compiler[@]}" -swift-version 5 -default-isolation MainActor -strict-concurrency=complete -parse-as-library \
  "ProEstimate AI/Core/Models/"{Project,Client,Estimate,AIGeneration,MaterialSuggestion}.swift \
  "ProEstimate AI/Core/AI/"{DeviceEstimateDraft,EstimateDraftContext,EstimateBackupConsent}.swift \
  "ProEstimate AI/Features/Projects/Creation/Models/ProjectCreationModels.swift" \
  "ProEstimate AI/Features/Projects/Detail/Services/"{GenerationService,LiveGenerationService}.swift \
  "ProEstimate AI/Features/Estimates/Creation/Models/EstimateCreationDraft.swift" \
  "ProEstimate AI/Features/Estimates/Creation/Services/EstimateCreationService.swift" \
  scripts/tests/AIRoutingRegressionTests.swift -o "$build_dir/ai-routing"
"$build_dir/ai-routing"
