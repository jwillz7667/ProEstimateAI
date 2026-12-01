import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  CORS_ORIGIN: z.string().default("*"),
  FAL_KEY: z.string().min(1).optional(),
  GOOGLE_AI_API_KEY: z.string().min(1).optional(),
  DEEPSEEK_API_KEY: z.string().min(1).optional(),
  // Image providers tried in order for AI previews. Default is Nano Banana
  // only: Google direct, then the same model through PiAPI. Add "fal" to use
  // FLUX.2 Flash as well, e.g. "google,piapi,fal".
  // Nano Banana 2.1 bills its reasoning ("thinking") tokens. "minimal" cuts a
  // 1K edit from about $0.049 to $0.036; "default" leaves Google's level.
  GOOGLE_IMAGE_THINKING_LEVEL: z
    .enum(["minimal", "low", "medium", "high", "default"])
    .default("minimal"),
  IMAGE_PROVIDER_ORDER: z
    .string()
    .default("google,piapi")
    .transform((value) => value.split(",").map((p) => p.trim().toLowerCase()).filter(Boolean))
    .pipe(z.array(z.enum(["google", "piapi", "fal"])).min(1)),
  // Model id for every DeepSeek call. Configurable because DeepSeek has been
  // renaming models (deepseek-chat -> deepseek-v4-flash); switch on Railway
  // after a test call instead of shipping a code change.
  DEEPSEEK_MODEL: z.string().min(1).default("deepseek-chat"),
  PIAPI_API_KEY: z.string().min(1).optional(),
  ADMIN_EMAILS: z.string().optional().default(""),
  GOOGLE_PLACES_API_KEY: z.string().min(1).optional(),
  // Single Google Cloud API key with Geocoding API, Maps Static API, and
  // Solar API (Building Insights) enabled. Used by src/lib/google-maps.ts
  // for lawn polygon geocoding, roof scouting, and the static-map proxy.
  GOOGLE_MAPS_API_KEY: z.string().min(1).optional(),
  // Google OAuth Client IDs. The iOS app obtains an ID token signed for
  // the iOS client; the backend then validates it accepting either client
  // ID as a valid `aud` (so a future Next.js web app can share this
  // backend without a separate verifier path).
  GOOGLE_OAUTH_IOS_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_OAUTH_WEB_CLIENT_ID: z.string().min(1).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  SERPAPI_API_KEY: z.string().min(1).optional(),
  REDIS_URL: z.string().url().optional(),
  STRIPE_API_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  STRIPE_PAYMENTS_ENABLED: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
  // The no-purchase 7-day account trial. Off by default: free accounts need
  // no payment method or email verification, so the trial was farmed with
  // throwaway accounts. Apple's own introductory offer is unaffected.
  ACCOUNT_TRIAL_ENABLED: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
  RESEND_FROM_EMAIL: z
    .string()
    .default("ProEstimate AI <noreply@proestimateai.com>"),
  API_BASE_URL: z
    .string()
    .default("https://proestimate-api-production-75e5.up.railway.app"),
  PUBLIC_WEB_BASE_URL: z
    .string()
    .url()
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return (url.protocol === "https:" || url.protocol === "http:") &&
        !url.username && !url.password;
    }, "Public website URL must use HTTP or HTTPS without credentials")
    .default("https://proestimateai.com"),
  PUBLIC_PROPOSAL_BASE_URL: z
    .string()
    .url()
    .default("https://proestimateai.com/proposal"),
  APP_STORE_ISSUER_ID: z.string().optional(),
  // App Store Server API credentials. When the issuer ID, key ID, and
  // PEM private key are all present, the backend cross-checks every
  // JWS-verified transaction against Apple's authoritative transaction
  // history as a defense-in-depth layer. If any are missing, the check
  // is skipped (warned once at the call site).
  APP_STORE_API_KEY_ID: z.string().optional(),
  APP_STORE_API_PRIVATE_KEY: z.string().optional(),
  // Selects which App Store Server API host to call. Sandbox/Production
  // host the same API surface but only return their own transactions —
  // hitting Production with a Sandbox transactionId returns 404, and
  // vice versa. We try the configured host first and fall back to the
  // other if Apple says the transaction wasn't found.
  APP_STORE_ENVIRONMENT: z.enum(["Production", "Sandbox"]).default("Production"),
});

function loadEnv() {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    console.error(
      "Invalid environment variables:",
      result.error.flatten().fieldErrors,
    );
    process.exit(1);
  }
  return result.data;
}

export const env = loadEnv();
