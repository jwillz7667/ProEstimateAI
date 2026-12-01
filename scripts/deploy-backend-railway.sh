#!/usr/bin/env bash
# Deploy the committed backend to Railway (ProEstimate-API, production).
#
# Railway is not connected to GitHub, so deploys are uploads. This uploads
# only files tracked by git at HEAD (no .env, no node_modules), laid out as
# backend/... to match the service's /backend root directory.
#
# Auth: either `railway login` on your machine, or a project token in
# RAILWAY_TOKEN (Railway dashboard > ProEstimate-API > Settings > Tokens).
# In a Claude cloud session the token lives in the environment's network
# secrets (host backboard.railway.com, header Project-Access-Token) and the
# CLI only needs a placeholder value.
#
# Usage: scripts/deploy-backend-railway.sh [--detach]
set -euo pipefail

PROJECT_ID="3ed10d99-04a7-4f9b-babb-94a7071024c6"
ENVIRONMENT_ID="0117903d-f058-4712-a55e-3407b6d89c01"
API_SERVICE_ID="51b3f663-7ff9-4ea9-b4a8-3861e3d90f4f"

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"

if [ -n "$(git status --porcelain -- backend)" ]; then
  echo "backend/ has uncommitted changes; commit them first so the deploy matches git." >&2
  exit 1
fi

railway_bin="${RAILWAY_BIN:-railway}"
if ! command -v "$railway_bin" >/dev/null 2>&1; then
  echo "Railway CLI not found. Install it with: npm i -g @railway/cli" >&2
  exit 1
fi

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
git archive HEAD backend | tar -x -C "$stage"

commit="$(git rev-parse --short HEAD)"
echo "Deploying backend at $commit ($(git ls-files backend | wc -l | tr -d ' ') tracked files)"

"$railway_bin" up "$stage" --path-as-root \
  --project "$PROJECT_ID" \
  --environment "$ENVIRONMENT_ID" \
  --service "$API_SERVICE_ID" \
  --message "backend $commit" \
  ${1:+"$1"} --ci
