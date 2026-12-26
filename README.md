<div align="center">

# ProEstimate AI

**AI estimating and invoicing for contractors — photo to proposal in minutes.**

[![Platform](https://img.shields.io/badge/platform-iOS%2026.4%2B-000000?style=flat-square&logo=apple&logoColor=white)](https://proestimateai.com)
[![Swift](https://img.shields.io/badge/Swift-6.x-F05138?style=flat-square&logo=swift&logoColor=white)](https://swift.org)
[![Node](https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![License](https://img.shields.io/badge/License-Proprietary-FF9230?style=flat-square)](./LICENSE)

<br />

<img src=".github/assets/readme/ai-preview.png" alt="ProEstimate AI — AI-generated before-and-after remodel preview on iPhone" width="340" />

<br /><br />

[Website](https://proestimateai.com) · [Architecture](#architecture) · [Getting started](#getting-started) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md) · [License](./LICENSE)

</div>

---

## Overview

ProEstimate AI helps contractors turn job notes and measurements into editable estimates, branded proposals and invoices. Apple Intelligence drafts on supported devices. Contractors can choose a DeepSeek backup or request a FLUX remodel preview separately.

Built as a native iOS application with a TypeScript backend. Shipping on the App Store for iOS 26.4+. Backend runs on Railway with managed PostgreSQL and Redis.

## Product tour

<table>
  <tr>
    <td align="center" width="33%">
      <img src=".github/assets/readme/dashboard.png" width="240" alt="Dashboard" />
      <br /><sub><b>Dashboard</b><br />Quick actions, recent projects, and an AI-preview entry point.</sub>
    </td>
    <td align="center" width="33%">
      <img src=".github/assets/readme/project-types.png" width="240" alt="Project type picker" />
      <br /><sub><b>Project types</b><br />Nine trade categories drive AI prompts and pricing defaults.</sub>
    </td>
    <td align="center" width="33%">
      <img src=".github/assets/readme/project-details.png" width="240" alt="Project details" />
      <br /><sub><b>Smart defaults</b><br />Budget, quality tier, and dimensions sharpen the AI output.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <img src=".github/assets/readme/ai-generating.png" width="240" alt="AI generation pipeline" />
      <br /><sub><b>Live generation</b><br />Four-stage pipeline with step-by-step feedback.</sub>
    </td>
    <td align="center" width="33%">
      <img src=".github/assets/readme/ai-preview.png" width="240" alt="Before and after remodel preview" />
      <br /><sub><b>Before / after</b><br />Optional remodel previews from a reference photo.</sub>
    </td>
    <td align="center" width="33%">
      <img src=".github/assets/readme/paywall.png" width="240" alt="Subscription paywall" />
      <br /><sub><b>StoreKit 2</b><br />Free credits, 7-day trial, monthly and annual tiers.</sub>
    </td>
  </tr>
</table>

## How it works

1. **Capture.** Enter the scope and measurements. Selected photos upload to the saved project even if you skip a preview. Manual and template estimates do not use an AI provider.
2. **Draft.** The app asks the [on-device Apple Foundation Models language model](https://developer.apple.com/documentation/foundationmodels) for structured material and labor suggestions. If the model is unavailable, the scope is too long or the result is unusable, a one-time prompt offers a DeepSeek text backup. Cancelling or a model safety refusal stops the request. Drafts still sync to the API and count toward the same app allowances. Confirm scope, units, rates and local taxes before sharing.
3. **Preview.** Images default off for every job. Select **Include a FLUX preview** before creation or submit a preview from the project screen. The server makes at most one FLUX.2 Flash submission per preview request ID. A standalone preview leaves the estimate and material selections unchanged.
4. **Send.** The contractor reviews the auto-built estimate, sends a branded proposal with a shareable approval link, and converts the approved estimate into an invoice with tracking for partial payments and overdue balances.

## Feature highlights

<table>
  <tr>
    <td width="33%" valign="top">
      <b>AI-powered visuals</b><br />
      <sub>Request a FLUX.2 Flash edit of a project photo or a concept image from a description.</sub>
    </td>
    <td width="33%" valign="top">
      <b>Structured estimates</b><br />
      <sub>Grouped material, labor, and other line items with per-item markup, taxation, discounts, and a DIY toggle that excludes labor for owner-operated jobs.</sub>
    </td>
    <td width="33%" valign="top">
      <b>Shareable proposals</b><br />
      <sub>Client-facing proposal pages with approval tokens. Marketing-site-hosted share links so clients do not need the app to respond.</sub>
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Invoicing</b><br />
      <sub>Auto-number-incremented invoices from approved estimates with partial payments, overdue banners, and send/receive state machine.</sub>
    </td>
    <td valign="top">
      <b>StoreKit 2 commerce</b><br />
      <sub>Seven-day introductory trial, server-authoritative entitlement, atomic free-tier credit consumption, App Store purchase reconciliation, and refund-driven revocation.</sub>
    </td>
    <td valign="top">
      <b>Bilingual</b><br />
      <sub>Native Localizable.xcstrings catalogs in English and Spanish. All user-facing copy, including paywall, onboarding, and proposal-sharing flows.</sub>
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Hardened auth</b><br />
      <sub>JWT access tokens with rotating refresh tokens, refresh-token reuse detection that revokes every session on the account, and Sign in with Apple.</sub>
    </td>
    <td valign="top">
      <b>Liquid Glass design</b><br />
      <sub>Apple&#39;s Liquid Glass language with a dark-first palette and <code>#FF9230</code> brand accent. Reusable design tokens and components across iOS.</sub>
    </td>
    <td valign="top">
      <b>iPad and iPhone</b><br />
      <sub>Responsive layouts adapt to iPad split view and large-canvas workflows, with native NavigationSplitView usage where appropriate.</sub>
    </td>
  </tr>
</table>

## Architecture

```
+---------------------------------------------------------------+
|  iOS App (SwiftUI, @Observable, Swift 6)                      |
|                                                               |
|  Views -> ViewModels -> Services -> APIClient -> URLSession   |
|                                         |                     |
|                                         v                     |
|              APIEndpoint enum (single source of truth)        |
|   JWT access/refresh, auto-retry on 401, PaywallError on 402  |
+---------------------------+-----------------------------------+
                            |  HTTPS JSON (snake_case)
                            v
+---------------------------------------------------------------+
|  Backend API (Express + TypeScript)                           |
|                                                               |
|  Router -> validate(Zod) -> Controller -> Service -> Prisma   |
|  sendSuccess / sendError envelope; AppError hierarchy         |
|  Rate limits, request IDs, Redis-backed counters              |
+---------------------------+-----------------------------------+
                            |
                            v
+---------------------------------------------------------------+
|  PostgreSQL (Railway)                                         |
|  Core domain + Commerce + Auth + Config tables                |
+---------------------------------------------------------------+
```

Key architectural decisions:

- Every HTTP response follows a strict envelope: `{ ok, data, meta }` for success, `{ ok: false, error }` for errors. Errors carry a `code`, `message`, and optional `field_errors` or `paywall` payload.
- Cursor-based pagination everywhere. No offset pagination.
- Refresh tokens rotate on every use. A detected reuse revokes every session for the user.
- Images are stored as base64 in PostgreSQL text columns and served as binary with immutable cache headers.
- Entitlements, usage credits, and feature flags are server-authoritative. The client mirrors them for UI responsiveness but never sources truth.
- Business logic lives exclusively in ViewModels (iOS) and services (backend). Views and controllers are thin.

## Tech stack

<table>
  <tr>
    <td><b>iOS</b></td>
    <td>
      Swift 6 &middot; SwiftUI &middot; @Observable &middot; SwiftData &middot; StoreKit 2 &middot; URLSession &middot; Xcode 26.4
    </td>
  </tr>
  <tr>
    <td><b>Backend</b></td>
    <td>
      Node.js 24+ &middot; TypeScript (strict) &middot; Express &middot; Zod &middot; Prisma &middot; PostgreSQL &middot; ioredis &middot; pino &middot; jose / jsonwebtoken &middot; bcryptjs &middot; Resend
    </td>
  </tr>
  <tr>
    <td><b>AI</b></td>
    <td>
      Apple Foundation Models &middot; DeepSeek text backup &middot; optional fal.ai FLUX.2 Flash
    </td>
  </tr>
  <tr>
    <td><b>Web</b></td>
    <td>
      Next.js 15 &middot; React 19 &middot; Tailwind 4 &middot; Three.js &middot; Framer Motion &middot; Vercel
    </td>
  </tr>
  <tr>
    <td><b>Infra</b></td>
    <td>
      Railway (API + PostgreSQL + Redis) &middot; Vercel (web) &middot; Docker &middot; GitHub Actions
    </td>
  </tr>
</table>

## Repository layout

```
.
+-- ProEstimate AI/              # iOS application sources (SwiftUI)
|   +-- App/                     # Entry point, router, global state, tabs
|   +-- Core/                    # Models, networking, persistence, utilities
|   +-- DesignSystem/            # Tokens, components, view extensions
|   +-- Features/                # Feature modules (Auth, Projects, Estimates, ...)
|   +-- Resources/               # Asset catalog, localized string catalogs
+-- ProEstimate AI.xcodeproj/    # Xcode project
+-- backend/                     # Node.js + TypeScript + Prisma API
|   +-- prisma/                  # Schema, migrations, seed
|   +-- src/
|   |   +-- app.ts               # Express composition
|   |   +-- index.ts             # Server entry point
|   |   +-- lib/                 # errors, envelope, jwt, hash, pagination
|   |   +-- middleware/          # auth, validate, requestId, rate-limit
|   |   +-- modules/             # Feature modules (route / ctrl / svc / dto / validators)
|   +-- Dockerfile
|   +-- railway.toml
+-- web/                         # Next.js marketing site
+-- .github/                     # CI, issue / PR templates, CODEOWNERS, assets
+-- .editorconfig
+-- .nvmrc
+-- CHANGELOG.md
+-- CONTRIBUTING.md
+-- LICENSE
+-- README.md
+-- SECURITY.md
```

## Getting started

### Prerequisites

- macOS with Xcode 26.4+ for iOS work
- Node.js 24+ — `nvm use` picks the pinned version from `.nvmrc`
- PostgreSQL 15+ (local install or Docker)
- Optional: Railway CLI for deployment, GitHub CLI for PR workflows

### iOS

```bash
open "ProEstimate AI.xcodeproj"
```

Bundle identifier: `Res.ProEstimate-AI` &middot; Deployment target: iOS 26.4.

Headless build:

```bash
xcodebuild \
  -project "ProEstimate AI.xcodeproj" \
  -scheme "ProEstimate AI" \
  -configuration Debug \
  -destination 'generic/platform=iOS Simulator' \
  build
```

### Backend

```bash
cd backend
cp .env.example .env              # populate DATABASE_URL, JWT secrets, AI keys
npm ci
npx prisma generate
npx prisma migrate dev
npm run dev                       # http://localhost:3000
```

| Command | Purpose |
| :------ | :------ |
| `npm run dev` | Node.js watch server with automatic reload |
| `npm run build` | Compile TypeScript into `dist/` |
| `npm start` | Run compiled server |
| `npm run prisma:studio` | Visual database browser |
| `npm run prisma:migrate` | Apply a new local migration |
| `npm run prisma:seed` | Seed the local database |

### Web

```bash
cd web
npm ci
npm run dev                       # http://localhost:3000
```

## Environment configuration

Backend variables (see `backend/.env.example`):

| Name | Required | Notes |
| :--- | :------- | :---- |
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `JWT_SECRET` | yes | At least 32 characters, access-token signing |
| `JWT_REFRESH_SECRET` | yes | At least 32 characters, refresh-token signing |
| `FAL_KEY` | for previews | FLUX.2 Flash through fal.ai. Missing credentials fail a requested image without contacting another provider. |
| `DEEPSEEK_API_KEY` | for cloud text | Backup for iOS estimates. Older clients still use server text. Configure separately for web support chat. |
| `DEEPSEEK_MODEL` | no | Defaults to `deepseek-flash` with thinking disabled. Set on each server independently. |
| `GOOGLE_PLACES_API_KEY` | no | Address autocomplete |
| `REDIS_URL` | recommended | Distributed rate-limit counters; falls back to in-memory |
| `RESEND_API_KEY` | no | Transactional email |
| `NODE_ENV` | no | `development` / `production` |

Keep provider credentials on the servers. Review [fal edit costs](https://fal.ai/models/fal-ai/flux-2/flash/edit) and [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing). Existing image order variables, Google image credentials and PiAPI credentials have no effect. Google Maps and sign-in configuration are independent.

### AI request contract and upgrade order

Deploy and verify the API before distributing the new app. New paths prevent an older API from silently discarding a device draft and starting a paid request. Both routes require authentication and use the existing subscription gate, daily attempt limits and company ownership checks.

- `POST /v1/estimates/generate/draft` takes `project_id` with either a validated `device_draft` or explicit `allow_cloud_text: true`.
- `POST /v1/projects/:projectId/generations/request` takes a prompt with the same choice of text source for wizard jobs. Only `generate_preview: true` plus a fresh `preview_request_id` UUID requests FLUX. Reuse the ID for delivery retries. A standalone `image_only: true` request forbids both text sources.
- The earlier estimate and generation routes remain available. A legacy Boolean can come from an automatic preference, so it alone cannot trigger a render. Older apps require an upgrade to request new images. Previously saved previews remain accessible.
- Device output contains a short overview, assumptions, exclusions, up to ten materials and one to six labor tasks. The server validates it, applies pricing safeguards and saves editable records. Device inference incurs no text API call. This is not an offline save or a subscription bypass.
- Run `scripts/tests/run-ai-routing-regressions.sh` for transport, fallback approval and cancellation tests. Test the iOS 26.4+ build on eligible and unsupported hardware before release. Verify English and Spanish estimates, a refused request and explicit FLUX access using synthetic inputs in staging.
- On a verified TestFlight install, open **Settings → App → TestFlight AI check**. Select **Run Apple Intelligence** for an unsaved sample on the device. Both FLUX and the preview ID should read **No**. **Inspect a FLUX request** should show **Yes** for both, with DeepSeek still off. This only inspects the request locally. Confirm provider traffic separately against the updated API.

## Engineering conventions

**iOS**
- `@Observable` for every stateful class. Never `ObservableObject` or `@Published`.
- Protocol-first services: `*ServiceProtocol: Sendable` with `Live*Service` and `Mock*Service` implementations. Default-parameter injection, no global container.
- Business logic lives in ViewModels. Views are declarative layout.
- Design tokens (`ColorTokens`, `SpacingTokens`, `TypographyTokens`, `RadiusTokens`) and shared components only. No hardcoded colors, fonts, radii, or spacing.
- Money is `Decimal`, not `Double`. Format with the shared `CurrencyText` view.
- Sheets driven by optional ids use `.sheet(item:)` with an `Identifiable` wrapper — `sheet(isPresented:) + if let id` has raced against us and is banned in new code.

**Backend**
- Strict TypeScript. No `any`. No unsafe casts at boundaries.
- Every module follows `route -> validator -> controller -> service -> dto`. No shortcuts.
- Every request body, query, and URL parameter validated with Zod via the shared `validate(schema, source)` middleware.
- Typed `AppError` subclasses only. Never raw `throw new Error(...)`.
- Multi-table writes run inside `prisma.$transaction` when atomicity matters.
- DTO functions are the single place Prisma models cross into API responses.
- snake_case on the wire, camelCase inside TypeScript.

**Cross-layer contract**

Changing one API endpoint touches five files in lockstep. A PR that changes fewer is almost always incomplete.

1. Backend: `route` + `validator` + `controller` + `service` + `dto`
2. iOS `APIEndpoint` enum case
3. iOS Decodable model matching the DTO shape
4. iOS service protocol method plus `LiveService` implementation
5. iOS ViewModel consuming the service

## Deployment

**Backend (Railway).** The Docker image runs `prisma migrate deploy && node dist/index.js` on boot, so pending migrations apply automatically on push.

```bash
cd backend
railway up --detach
railway variables --set "KEY=value"
railway logs
```

Health endpoint: `GET /health`.

**Web (Vercel).** The `web/` directory deploys to Vercel through the standard git integration. Build command: `next build`.

**iOS (App Store).** Archive from Xcode and submit through App Store Connect. TestFlight is the recommended pre-release channel.

## Contributing

Contributions are restricted to authorized team members. Standards, branch strategy, commit conventions, and review expectations are documented in [CONTRIBUTING.md](./CONTRIBUTING.md).

## Security

Do not file public issues for suspected vulnerabilities. Private disclosure instructions are in [SECURITY.md](./SECURITY.md).

## License

Copyright &copy; 2026 Viral Ventures LLC. All Rights Reserved.

ProEstimate AI is a product of Viral Ventures LLC (Minnesota, United States). The software is proprietary; unauthorized copying, modification, distribution, or use is strictly prohibited. Full terms in [LICENSE](./LICENSE).

## Contact

| Purpose | Address |
| :------ | :------ |
| Licensing, partnerships, legal | [legal@proestimateai.com](mailto:legal@proestimateai.com) |
| Security disclosures | [security@proestimateai.com](mailto:security@proestimateai.com) |
| Customer support | [support@proestimateai.com](mailto:support@proestimateai.com) |
| Privacy | [privacy@proestimateai.com](mailto:privacy@proestimateai.com) |
| Website | [proestimateai.com](https://proestimateai.com) |

<div align="center">
<sub>Built by Viral Ventures LLC &middot; Minnesota, USA</sub>
</div>
