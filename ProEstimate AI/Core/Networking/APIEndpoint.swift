import Foundation

/// Defines all API endpoints as a type-safe enum with computed properties
/// for path, HTTP method, request body, and auth requirements.
/// Adding a new endpoint is a single enum case — no scattered string URLs.
enum APIEndpoint: Sendable {
    // MARK: - Auth

    case authLogin(email: String, password: String)
    case authSignup(email: String, password: String, fullName: String, companyName: String)
    case authAppleSignIn(body: Encodable & Sendable)
    /// Google OAuth sign-in. Body carries the ID token Google issued for
    /// the iOS Client; backend verifies + provisions / logs the user in.
    case authGoogleSignIn(body: Encodable & Sendable)
    case authRefreshToken(refreshToken: String)
    case authLogout(refreshToken: String)
    case authForgotPassword(email: String)

    // MARK: - Devices (APNs)

    /// Register or refresh the device's APNs token. The backend rebinds the
    /// token to the current authed user, so resigning into a different
    /// account on the same device transparently transfers ownership.
    case registerApnsToken(token: String, bundleId: String)
    /// Best-effort deregister on sign-out. Apple also reports 410 to APNs
    /// when the app is uninstalled, so the backend prunes those rows
    /// independently — this endpoint just keeps the table tight.
    case deregisterApnsToken(token: String)

    // MARK: - User / Company

    case getMe
    case deleteMe
    case getCompany
    case updateCompany(body: Encodable & Sendable)
    case uploadCompanyLogo(body: Encodable & Sendable)
    case deleteCompanyLogo

    // MARK: - Clients

    case listClients(cursor: String?)
    case listClientProjects(clientId: String, cursor: String?)
    case getClient(id: String)
    case createClient(body: Encodable & Sendable)
    case updateClient(id: String, body: Encodable & Sendable)
    case deleteClient(id: String)

    // MARK: - Projects

    case listProjects(cursor: String?)
    case getProject(id: String)
    case createProject(body: Encodable & Sendable)
    case updateProject(id: String, body: Encodable & Sendable)
    case deleteProject(id: String)
    case listJobCosts(projectId: String, cursor: String?, includeVoided: Bool = false)
    case createJobCost(projectId: String, body: Encodable & Sendable)
    case voidJobCost(id: String)
    case uploadJobCostReceipt(id: String, body: Encodable & Sendable)
    case getJobCostReceipt(id: String)

    // MARK: - Assets

    case listAssets(projectId: String)
    case uploadAsset(projectId: String, body: Encodable & Sendable)
    case deleteAsset(id: String)

    // MARK: - AI Generations

    case listGenerations(projectId: String)
    case createGeneration(projectId: String, body: Encodable & Sendable)
    case getGeneration(id: String)

    // MARK: - Material Suggestions

    case listMaterialSuggestions(generationId: String)
    case updateMaterialSelection(id: String, isSelected: Bool)

    // MARK: - Estimates

    case listEstimates(projectId: String?, clientId: String? = nil, cursor: String? = nil)
    case getEstimate(id: String)
    case createEstimate(body: Encodable & Sendable)
    /// AI-generate a complete estimate from the project's materials + the
    /// company's branding and defaults. Body: `{ project_id: String }`.
    case generateAIEstimate(body: Encodable & Sendable)
    case updateEstimate(id: String, body: Encodable & Sendable)
    case reviseEstimate(id: String, body: Encodable & Sendable)
    case deleteEstimate(id: String)

    case listChangeOrders(projectId: String, cursor: String?)
    case getChangeOrder(id: String)
    case createChangeOrder(body: Encodable & Sendable)
    case applyChangeOrder(id: String, body: Encodable & Sendable)

    // MARK: - Estimate Library

    case listEstimateTemplates(query: String?, cursor: String?)
    case saveEstimateTemplate(body: Encodable & Sendable)
    case instantiateEstimateTemplate(id: String, body: Encodable & Sendable)
    case deleteEstimateTemplate(id: String)
    case duplicateEstimate(id: String, body: Encodable & Sendable)
    case listSavedEstimateItems(query: String?, cursor: String?)
    case saveEstimateLibraryItem(body: Encodable & Sendable)
    case updateEstimateLibraryItem(id: String, body: Encodable & Sendable)
    case applyEstimateLibraryItem(id: String, body: Encodable & Sendable)
    case deleteEstimateLibraryItem(id: String)
    case getMerchantPaymentSettings
    case startMerchantPaymentOnboarding(body: Encodable & Sendable)

    // MARK: - Estimate Line Items

    case listEstimateLineItems(estimateId: String)
    case createEstimateLineItem(estimateId: String, body: Encodable & Sendable)
    case batchCreateEstimateLineItems(estimateId: String, body: Encodable & Sendable)
    case updateEstimateLineItem(id: String, body: Encodable & Sendable)
    case deleteEstimateLineItem(id: String)
    case reviewEstimatePrice(id: String, body: Encodable & Sendable)

    // MARK: - Proposals

    case listProposals(projectId: String?, cursor: String? = nil)
    case getProposal(id: String)
    case createProposal(body: Encodable & Sendable)
    case updateProposal(id: String, body: Encodable & Sendable)
    /// Send the proposal to the client (status → sent, emails client). Body
    /// optionally carries a `client_message` override.
    case sendProposal(id: String, body: Encodable & Sendable)
    case deleteProposal(id: String)

    // MARK: - Follow-ups

    case getFollowUpHistory(kind: String, entityId: String)
    case queueFollowUp(body: Encodable & Sendable)
    case getFollowUpSettings
    case updateFollowUpSettings(body: Encodable & Sendable)

    // MARK: - Estimate Exports (saved PDFs)

    case listEstimateExports(estimateId: String)
    case listProjectEstimateExports(projectId: String)
    case createEstimateExport(estimateId: String, body: Encodable & Sendable)
    case getEstimateExport(id: String)
    case deleteEstimateExport(id: String)

    // MARK: - Invoices

    /// List invoices for the company, optionally scoped to a single
    /// project. `cursor` drives cursor-based pagination.
    case listInvoices(projectId: String? = nil, cursor: String? = nil)
    case getInvoice(id: String)
    case updateInvoice(id: String, body: Encodable & Sendable)
    /// Mark an invoice as sent. Empty body — the backend stamps `sent_at`
    /// and transitions the status.
    case sendInvoice(id: String)
    case deleteInvoice(id: String)
    /// Convert an approved estimate into a DRAFT invoice (Pro-gated). Body
    /// carries optional `due_date` / `notes` / `payment_instructions`
    /// overrides; money and line items are copied from the estimate.
    case convertEstimateToInvoice(estimateId: String, body: Encodable & Sendable)
    /// Server-rendered binary PDF of the invoice. Fetched via `requestData`
    /// since the response is a PDF, not a JSON envelope.
    case exportInvoicePDF(id: String)
    case getInvoiceFinance(id: String)
    case recordInvoicePayment(id: String, body: Encodable & Sendable)
    case updateInvoiceSchedule(id: String, body: Encodable & Sendable)
    case cancelInvoiceCheckout(id: String, body: Encodable & Sendable)
    case reviewInvoiceRefund(id: String, body: Encodable & Sendable)

    // MARK: - Invoice Line Items

    case listInvoiceLineItems(invoiceId: String)

    // MARK: - Pricing Profiles

    case listPricingProfiles(cursor: String?)
    case getPricingProfile(id: String)
    case createPricingProfile(body: Encodable & Sendable)
    case updatePricingProfile(id: String, body: Encodable & Sendable)
    case deletePricingProfile(id: String)

    // MARK: - Labor Rate Rules

    case listLaborRateRules(profileId: String)
    case createLaborRateRule(profileId: String, body: Encodable & Sendable)
    case updateLaborRateRule(id: String, body: Encodable & Sendable)
    case deleteLaborRateRule(id: String)

    // MARK: - Activity Log

    case listActivityLog(projectId: String, cursor: String?)

    // MARK: - Commerce

    case getCommerceProducts
    case getEntitlement
    case createPurchaseAttempt(body: Encodable & Sendable)
    case syncTransaction(body: Encodable & Sendable)
    case restorePurchases(body: Encodable & Sendable)

    // MARK: - Usage

    case getUsage
    case checkUsage(body: Encodable & Sendable)

    // MARK: - Dashboard

    case getDashboardSummary
    case getDashboardAttention

    // MARK: - Materials Pricing

    case searchMaterialsPricing(query: String, zipCode: String?, sort: String?, maxResults: Int?)
    case projectMaterialsPricing(projectType: String, zipCode: String?)

    // MARK: - Property Maps

    /// Geocode a free-form address to lat/lng + ZIP / city / region.
    case mapsGeocode(body: Encodable & Sendable)
    /// Compute lawn polygon area in sq ft. Optional `project_id` writes
    /// the result back to the project (lawn_area_sq_ft + lat/lng).
    case mapsLawnArea(body: Encodable & Sendable)
    /// Roof scouting via Google Solar API. Accepts address OR lat/lng.
    /// Optional `project_id` writes total roof area back to the project.
    case mapsRoofScouting(body: Encodable & Sendable)
}

// MARK: - Computed Properties

extension APIEndpoint {
    /// The URL path relative to the API base URL.
    var path: String {
        switch self {
        // Auth
        case .authLogin: return "/auth/login"
        case .authSignup: return "/auth/signup"
        case .authAppleSignIn: return "/auth/apple-signin"
        case .authGoogleSignIn: return "/auth/google-signin"
        case .authRefreshToken: return "/auth/refresh"
        case .authLogout: return "/auth/logout"
        case .authForgotPassword: return "/auth/forgot-password"
        // Devices
        case .registerApnsToken: return "/devices/apns"
        case .deregisterApnsToken: return "/devices/apns"
        // User / Company
        case .getMe: return "/users/me"
        case .deleteMe: return "/users/me"
        case .getCompany: return "/companies/me"
        case .updateCompany: return "/companies/me"
        case .uploadCompanyLogo: return "/companies/me/logo"
        case .deleteCompanyLogo: return "/companies/me/logo"
        // Clients
        case .listClients: return "/clients"
        case let .listClientProjects(clientId, _): return "/clients/\(clientId)/projects"
        case let .getClient(id): return "/clients/\(id)"
        case .createClient: return "/clients"
        case let .updateClient(id, _): return "/clients/\(id)"
        case let .deleteClient(id): return "/clients/\(id)"
        // Projects
        case .listProjects: return "/projects"
        case let .getProject(id): return "/projects/\(id)"
        case .createProject: return "/projects"
        case let .updateProject(id, _): return "/projects/\(id)"
        case let .deleteProject(id): return "/projects/\(id)"
        case let .listChangeOrders(projectId, _): return "/projects/\(projectId)/change-orders"
        case let .getChangeOrder(id): return "/change-orders/\(id)"
        case .createChangeOrder: return "/change-orders"
        case let .applyChangeOrder(id, _): return "/change-orders/\(id)/apply"
        case let .listJobCosts(projectId, _, _), let .createJobCost(projectId, _): return "/projects/\(projectId)/costs"
        case let .voidJobCost(id): return "/job-costs/\(id)"
        case let .uploadJobCostReceipt(id, _), let .getJobCostReceipt(id): return "/job-costs/\(id)/receipt"
        // Assets
        case let .listAssets(projectId): return "/projects/\(projectId)/assets"
        case let .uploadAsset(projectId, _): return "/projects/\(projectId)/assets"
        case let .deleteAsset(id): return "/assets/\(id)"
        // AI Generations
        case let .listGenerations(projectId): return "/projects/\(projectId)/generations"
        // Distinct write paths fail closed on pre-device servers instead of
        // ignoring a local draft and buying another generation.
        case let .createGeneration(projectId, _): return "/projects/\(projectId)/generations/request"
        case let .getGeneration(id): return "/generations/\(id)"
        // Material Suggestions
        case let .listMaterialSuggestions(generationId): return "/generations/\(generationId)/materials"
        case let .updateMaterialSelection(id, _): return "/materials/\(id)"
        // Estimates
        case .listEstimates: return "/estimates"
        case let .getEstimate(id): return "/estimates/\(id)"
        case .createEstimate: return "/estimates"
        case .generateAIEstimate: return "/estimates/generate/draft"
        case let .updateEstimate(id, _): return "/estimates/\(id)"
        case let .reviseEstimate(id, _): return "/estimates/\(id)/revise"
        case let .deleteEstimate(id): return "/estimates/\(id)"
        case .listEstimateTemplates: return "/estimate-library/templates"
        case .saveEstimateTemplate: return "/estimate-library/templates/from-estimate"
        case let .instantiateEstimateTemplate(id, _): return "/estimate-library/templates/\(id)/instantiate"
        case let .deleteEstimateTemplate(id): return "/estimate-library/templates/\(id)"
        case let .duplicateEstimate(id, _): return "/estimate-library/estimates/\(id)/duplicate"
        case .listSavedEstimateItems, .saveEstimateLibraryItem: return "/estimate-library/items"
        case let .updateEstimateLibraryItem(id, _), let .deleteEstimateLibraryItem(id): return "/estimate-library/items/\(id)"
        case let .applyEstimateLibraryItem(id, _): return "/estimate-library/items/\(id)/apply"
        case .getMerchantPaymentSettings: return "/payment-settings"
        case .startMerchantPaymentOnboarding: return "/payment-settings/onboarding"
        // Estimate Line Items
        case let .listEstimateLineItems(estimateId): return "/estimates/\(estimateId)/line-items"
        case let .createEstimateLineItem(estimateId, _): return "/estimates/\(estimateId)/line-items"
        case let .batchCreateEstimateLineItems(estimateId, _): return "/estimates/\(estimateId)/line-items/batch"
        case let .updateEstimateLineItem(id, _): return "/estimate-line-items/\(id)"
        case let .deleteEstimateLineItem(id): return "/estimate-line-items/\(id)"
        case let .reviewEstimatePrice(id, _): return "/estimate-line-items/\(id)/price-review"
        // Proposals
        case .listProposals: return "/proposals"
        case let .getProposal(id): return "/proposals/\(id)"
        case .createProposal: return "/proposals"
        case let .updateProposal(id, _): return "/proposals/\(id)"
        case let .sendProposal(id, _): return "/proposals/\(id)/send"
        case let .deleteProposal(id): return "/proposals/\(id)"
        case .getFollowUpHistory: return "/follow-ups/history"
        case .queueFollowUp: return "/follow-ups"
        case .getFollowUpSettings, .updateFollowUpSettings: return "/follow-ups/settings"
        // Estimate Exports
        case let .listEstimateExports(estimateId): return "/estimates/\(estimateId)/exports"
        case let .listProjectEstimateExports(projectId): return "/projects/\(projectId)/estimate-exports"
        case let .createEstimateExport(estimateId, _): return "/estimates/\(estimateId)/exports"
        case let .getEstimateExport(id): return "/estimate-exports/\(id)"
        case let .deleteEstimateExport(id): return "/estimate-exports/\(id)"
        // Invoices
        case .listInvoices: return "/invoices"
        case let .getInvoice(id): return "/invoices/\(id)"
        case let .updateInvoice(id, _): return "/invoices/\(id)"
        case let .sendInvoice(id): return "/invoices/\(id)/send"
        case let .deleteInvoice(id): return "/invoices/\(id)"
        case let .convertEstimateToInvoice(estimateId, _): return "/estimates/\(estimateId)/convert-to-invoice"
        case let .exportInvoicePDF(id): return "/invoices/\(id)/export"
        case let .getInvoiceFinance(id): return "/invoices/\(id)/finance"
        case let .recordInvoicePayment(id, _): return "/invoices/\(id)/finance/payments"
        case let .updateInvoiceSchedule(id, _): return "/invoices/\(id)/finance/schedule"
        case let .cancelInvoiceCheckout(id, _): return "/invoices/\(id)/checkout/cancel"
        case let .reviewInvoiceRefund(id, _): return "/invoices/\(id)/checkout/refund-review"
        // Invoice Line Items
        case let .listInvoiceLineItems(invoiceId): return "/invoices/\(invoiceId)/line-items"
        // Pricing Profiles
        case .listPricingProfiles: return "/pricing-profiles"
        case let .getPricingProfile(id): return "/pricing-profiles/\(id)"
        case .createPricingProfile: return "/pricing-profiles"
        case let .updatePricingProfile(id, _): return "/pricing-profiles/\(id)"
        case let .deletePricingProfile(id): return "/pricing-profiles/\(id)"
        // Labor Rate Rules
        case let .listLaborRateRules(profileId): return "/pricing-profiles/\(profileId)/labor-rates"
        case let .createLaborRateRule(profileId, _): return "/pricing-profiles/\(profileId)/labor-rates"
        case let .updateLaborRateRule(id, _): return "/labor-rates/\(id)"
        case let .deleteLaborRateRule(id): return "/labor-rates/\(id)"
        // Activity Log
        case let .listActivityLog(projectId, _): return "/projects/\(projectId)/activity"
        // Commerce
        case .getCommerceProducts: return "/commerce/products"
        case .getEntitlement: return "/commerce/entitlement"
        case .createPurchaseAttempt: return "/commerce/purchase-attempt"
        case .syncTransaction: return "/commerce/transactions/sync"
        case .restorePurchases: return "/commerce/restore"
        // Usage
        case .getUsage: return "/usage"
        case .checkUsage: return "/usage/check"
        // Dashboard
        case .getDashboardSummary: return "/dashboard/summary"
        case .getDashboardAttention: return "/dashboard/attention"
        // Materials Pricing
        case .searchMaterialsPricing: return "/materials-pricing/search"
        case .projectMaterialsPricing: return "/materials-pricing/project"
        // Property Maps
        case .mapsGeocode: return "/maps/geocode"
        case .mapsLawnArea: return "/maps/lawn-area"
        case .mapsRoofScouting: return "/maps/roof-scouting"
        }
    }

    /// The HTTP method for this endpoint.
    var method: HTTPMethod {
        switch self {
        case .authLogin, .authSignup, .authAppleSignIn, .authGoogleSignIn,
             .authRefreshToken, .authLogout,
             .authForgotPassword,
             .uploadCompanyLogo,
             .registerApnsToken,
             .createClient, .createProject, .uploadAsset, .createGeneration, .createJobCost, .uploadJobCostReceipt,
             .createEstimate, .generateAIEstimate, .reviseEstimate, .createEstimateLineItem, .batchCreateEstimateLineItems,
             .saveEstimateTemplate, .instantiateEstimateTemplate, .duplicateEstimate, .saveEstimateLibraryItem, .applyEstimateLibraryItem,
             .startMerchantPaymentOnboarding,
             .createEstimateExport, .reviewEstimatePrice, .createChangeOrder, .applyChangeOrder,
             .createProposal, .sendProposal, .queueFollowUp,
             .sendInvoice, .convertEstimateToInvoice, .recordInvoicePayment, .cancelInvoiceCheckout, .reviewInvoiceRefund,
             .createPricingProfile, .createLaborRateRule,
             .createPurchaseAttempt, .syncTransaction, .restorePurchases,
             .checkUsage,
             .mapsGeocode, .mapsLawnArea, .mapsRoofScouting:
            return .post

        case .updateCompany, .updateClient, .updateProject,
             .updateEstimateLibraryItem,
             .updateMaterialSelection, .updateEstimate, .updateEstimateLineItem,
             .updateProposal, .updateInvoice, .updateFollowUpSettings,
             .updatePricingProfile, .updateLaborRateRule:
            return .patch

        case .deleteMe,
             .deleteCompanyLogo,
             .deregisterApnsToken,
             .deleteClient, .deleteProject, .deleteAsset, .voidJobCost,
             .deleteEstimate, .deleteEstimateLineItem,
             .deleteEstimateTemplate, .deleteEstimateLibraryItem,
             .deleteProposal, .deleteInvoice,
             .deleteEstimateExport,
             .deletePricingProfile, .deleteLaborRateRule:
            return .delete

        case .updateInvoiceSchedule:
            return .put

        default:
            return .get
        }
    }

    /// Per-request idle timeout override. The AI estimate endpoint sends no
    /// bytes until DeepSeek finishes (the server caps that at ~105s), so the
    /// session's 30s idle timeout would abandon a request the server still
    /// completes and bills. `nil` keeps the session default.
    var timeoutInterval: TimeInterval? {
        switch self {
        case .generateAIEstimate: return 115
        default: return nil
        }
    }

    /// Whether this endpoint requires an Authorization header with a bearer token.
    var requiresAuth: Bool {
        switch self {
        case .authLogin, .authSignup, .authAppleSignIn, .authGoogleSignIn,
             .authRefreshToken, .authLogout, .authForgotPassword:
            return false
        default:
            return true
        }
    }

    /// Optional query parameters appended to the URL.
    var queryItems: [URLQueryItem]? {
        switch self {
        case let .getFollowUpHistory(kind, entityId):
            return [URLQueryItem(name: "entity_kind", value: kind), URLQueryItem(name: "entity_id", value: entityId)]
        case let .listEstimateTemplates(query, cursor), let .listSavedEstimateItems(query, cursor):
            var items: [URLQueryItem] = []
            if let query, !query.isEmpty { items.append(URLQueryItem(name: "q", value: query)) }
            if let cursor { items.append(URLQueryItem(name: "cursor", value: cursor)) }
            return items.isEmpty ? nil : items
        case let .listClients(cursor):
            return cursor.map { [URLQueryItem(name: "cursor", value: $0)] }
        case let .listClientProjects(_, cursor):
            return cursor.map { [URLQueryItem(name: "cursor", value: $0)] }
        case let .listProjects(cursor):
            return cursor.map { [URLQueryItem(name: "cursor", value: $0)] }
        case let .listChangeOrders(_, cursor):
            return cursor.map { [URLQueryItem(name: "cursor", value: $0)] } ?? []
        case let .listJobCosts(_, cursor, includeVoided):
            var items: [URLQueryItem] = []
            if let cursor { items.append(URLQueryItem(name: "cursor", value: cursor)) }
            if includeVoided { items.append(URLQueryItem(name: "include_voided", value: "true")) }
            return items.isEmpty ? nil : items
        case let .listEstimates(projectId, clientId, cursor):
            var items: [URLQueryItem] = []
            if let projectId { items.append(URLQueryItem(name: "project_id", value: projectId)) }
            if let clientId { items.append(URLQueryItem(name: "client_id", value: clientId)) }
            if let cursor { items.append(URLQueryItem(name: "cursor", value: cursor)) }
            return items.isEmpty ? nil : items
        case let .listProposals(projectId, cursor):
            var items: [URLQueryItem] = []
            if let projectId { items.append(URLQueryItem(name: "project_id", value: projectId)) }
            if let cursor { items.append(URLQueryItem(name: "cursor", value: cursor)) }
            return items.isEmpty ? nil : items
        case let .listPricingProfiles(cursor):
            return cursor.map { [URLQueryItem(name: "cursor", value: $0)] }
        case let .listInvoices(projectId, cursor):
            var items: [URLQueryItem] = []
            if let projectId { items.append(URLQueryItem(name: "project_id", value: projectId)) }
            if let cursor { items.append(URLQueryItem(name: "cursor", value: cursor)) }
            return items.isEmpty ? nil : items
        case let .listActivityLog(_, cursor):
            return cursor.map { [URLQueryItem(name: "cursor", value: $0)] }
        case let .searchMaterialsPricing(query, zipCode, sort, maxResults):
            var items = [URLQueryItem(name: "query", value: query)]
            if let zipCode { items.append(URLQueryItem(name: "zip_code", value: zipCode)) }
            if let sort { items.append(URLQueryItem(name: "sort", value: sort)) }
            if let maxResults { items.append(URLQueryItem(name: "max_results", value: String(maxResults))) }
            return items
        case let .projectMaterialsPricing(projectType, zipCode):
            var items = [URLQueryItem(name: "project_type", value: projectType)]
            if let zipCode { items.append(URLQueryItem(name: "zip_code", value: zipCode)) }
            return items
        default:
            return nil
        }
    }

    /// The request body, if any. Callers encode this into the URLRequest.
    var body: (any Encodable & Sendable)? {
        switch self {
        case let .authLogin(email, password):
            return LoginBody(email: email, password: password)
        case let .authSignup(email, password, fullName, companyName):
            return SignupBody(email: email, password: password, fullName: fullName, companyName: companyName)
        case let .authAppleSignIn(body):
            return body
        case let .authGoogleSignIn(body):
            return body
        case let .authRefreshToken(refreshToken), let .authLogout(refreshToken):
            return RefreshBody(refreshToken: refreshToken)
        case let .authForgotPassword(email):
            return ForgotPasswordBody(email: email)
        case let .updateCompany(body),
             let .uploadCompanyLogo(body),
             let .createClient(body), let .updateClient(_, body),
             let .createProject(body), let .updateProject(_, body),
             let .createJobCost(_, body), let .uploadJobCostReceipt(_, body),
             let .uploadAsset(_, body),
             let .createGeneration(_, body),
             let .createChangeOrder(body), let .applyChangeOrder(_, body),
             let .createEstimate(body), let .generateAIEstimate(body),
             let .updateEstimate(_, body), let .reviseEstimate(_, body),
             let .saveEstimateTemplate(body), let .instantiateEstimateTemplate(_, body), let .duplicateEstimate(_, body),
             let .saveEstimateLibraryItem(body), let .updateEstimateLibraryItem(_, body), let .applyEstimateLibraryItem(_, body),
             let .startMerchantPaymentOnboarding(body),
             let .createEstimateLineItem(_, body), let .batchCreateEstimateLineItems(_, body), let .updateEstimateLineItem(_, body),
             let .reviewEstimatePrice(_, body),
             let .createEstimateExport(_, body),
             let .createProposal(body), let .updateProposal(_, body),
             let .sendProposal(_, body), let .queueFollowUp(body), let .updateFollowUpSettings(body),
             let .updateInvoice(_, body), let .convertEstimateToInvoice(_, body),
             let .recordInvoicePayment(_, body), let .updateInvoiceSchedule(_, body),
             let .cancelInvoiceCheckout(_, body), let .reviewInvoiceRefund(_, body),
             let .createPricingProfile(body), let .updatePricingProfile(_, body),
             let .createLaborRateRule(_, body), let .updateLaborRateRule(_, body),
             let .createPurchaseAttempt(body), let .syncTransaction(body),
             let .restorePurchases(body), let .checkUsage(body),
             let .mapsGeocode(body), let .mapsLawnArea(body),
             let .mapsRoofScouting(body):
            return body
        case let .updateMaterialSelection(_, isSelected):
            return MaterialSelectionBody(isSelected: isSelected)
        case let .registerApnsToken(token, bundleId):
            return ApnsRegisterBody(token: token, bundleId: bundleId)
        case let .deregisterApnsToken(token):
            return ApnsDeregisterBody(token: token)
        default:
            return nil
        }
    }
}

// MARK: - HTTP Method

enum HTTPMethod: String, Sendable {
    case get = "GET"
    case post = "POST"
    case patch = "PATCH"
    case put = "PUT"
    case delete = "DELETE"
}

// MARK: - Internal Body Types

/// Login request body.
private struct LoginBody: Encodable, Sendable {
    let email: String
    let password: String
}

/// Signup request body.
private struct SignupBody: Encodable, Sendable {
    let email: String
    let password: String
    let fullName: String
    let companyName: String

    enum CodingKeys: String, CodingKey {
        case email, password
        case fullName = "full_name"
        case companyName = "company_name"
    }
}

/// Token refresh request body.
private struct RefreshBody: Encodable, Sendable {
    let refreshToken: String

    enum CodingKeys: String, CodingKey {
        case refreshToken = "refresh_token"
    }
}

/// Forgot password request body.
private struct ForgotPasswordBody: Encodable, Sendable {
    let email: String
}

/// Material selection toggle body.
private struct MaterialSelectionBody: Encodable, Sendable {
    let isSelected: Bool

    enum CodingKeys: String, CodingKey {
        case isSelected = "is_selected"
    }
}

/// APNs token registration body. The hex string is what
/// `application(_:didRegisterForRemoteNotificationsWithDeviceToken:)`
/// produces from the raw `Data` token Apple hands back — the backend
/// uses it as the unique key in its `DeviceToken` table.
private struct ApnsRegisterBody: Encodable, Sendable {
    let token: String
    let bundleId: String

    enum CodingKeys: String, CodingKey {
        case token
        case bundleId = "bundle_id"
    }
}

private struct ApnsDeregisterBody: Encodable, Sendable {
    let token: String
}
