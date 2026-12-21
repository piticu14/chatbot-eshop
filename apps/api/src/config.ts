import { z } from 'zod';

/** An empty variable (as in .env.example) means "use the default", not 0. */
const unsetIfEmpty = (v: unknown) => (v === '' ? undefined : v);
const count = (fallback: number) =>
  z.preprocess(unsetIfEmpty, z.coerce.number().int().positive().default(fallback));
const perMinute = count;
const perDay = count;
const usd = (fallback: number) =>
  z.preprocess(unsetIfEmpty, z.coerce.number().positive().default(fallback));
const optionalText = z.preprocess(unsetIfEmpty, z.string().min(1).optional());

const ConfigSchema = z
  .object({
    API_HOST: z.string().min(1).default('127.0.0.1'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
    /** Reverse proxies in front of the API. 0: ignore X-Forwarded-For, which a client can forge. */
    TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),
    /** Base64 DER (PKCS #8 and SPKI). Create with `pnpm --filter api keys`. */
    JWT_PRIVATE_KEY: z.base64().min(1),
    JWT_PUBLIC_KEY: z.base64().min(1),
    /** No default: a deployment must never serve fake answers by accident. */
    ANSWER_MODEL: z.enum(['fake', 'claude']),
    /** Required with ANSWER_MODEL=claude. A Track B key, never Track A's (ADR 0003). */
    ANTHROPIC_API_KEY: z.string().optional(),
    /** The strong model: comparisons, multi-condition searches, long conversations, low confidence. */
    ANTHROPIC_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
    /** The default model. */
    ANTHROPIC_FAST_MODEL: z.string().min(1).default('claude-haiku-5-5'),
    /** ADR 0004: `global`. `us` costs 1.1×. Stored per answer from `usage.inference_geo`. */
    ANTHROPIC_INFERENCE_GEO: z.enum(['global', 'us']).default('global'),
    ANTHROPIC_EFFORT: z.enum(['low', 'medium', 'high']).default('low'),
    /** Where the fake model's product links point. The demo uses its local shop page. */
    FAKE_SHOP_URL: z.url().default('https://demo-shop.example'),
    /** ASSUMPTION (ADR 0009): $10 a month for a tenant without its own `monthly_budget_usd`. */
    DEFAULT_TENANT_MONTHLY_BUDGET_USD: usd(10),
    /** The most one answer may cost; reserved while it runs, so parallel answers cannot overrun. */
    ANSWER_MAX_COST_USD: usd(0.05),
    /** All shops together, per UTC day. Empty: no platform cap (the Anthropic spend limit remains). */
    GLOBAL_DAILY_COST_LIMIT_USD: z.preprocess(
      unsetIfEmpty,
      z.coerce.number().positive().optional(),
    ),
    /** The whole answer, tools included (guide B-08). */
    ANSWER_TIMEOUT_MS: count(45_000),
    /** ASSUMPTION (ADR 0009). A new token is a new visitor, so the IP limit matters too. */
    RATE_LIMIT_MESSAGES_PER_VISITOR_DAY: perDay(50),
    RATE_LIMIT_MESSAGES_PER_IP_DAY: perDay(300),
    /** Above either, a new session from that IP needs a Turnstile challenge (ASSUMPTION, ADR 0009). */
    CHALLENGE_SESSIONS_PER_IP_HOUR: count(10),
    CHALLENGE_MESSAGES_PER_IP_DAY: perDay(30),
    /** Both or neither. Without them, an IP over the challenge thresholds gets 429 instead. */
    TURNSTILE_SITE_KEY: optionalText,
    TURNSTILE_SECRET_KEY: optionalText,
    RATE_LIMIT_SESSIONS_PER_IP: perMinute(20),
    RATE_LIMIT_MESSAGES_PER_VISITOR: perMinute(10),
    RATE_LIMIT_MESSAGES_PER_IP: perMinute(30),
    RATE_LIMIT_MESSAGES_PER_TENANT: perMinute(300),
    RATE_LIMIT_PUSH_PER_SITE: perMinute(600),
    RATE_LIMIT_PUSH_PER_IP: perMinute(600),
    /** Site secrets and the customer hash (B-10); the worker uses the same key. */
    SECRETS_ENCRYPTION_KEY: z.base64().min(1),
    /** ASSUMPTION (ADR 0011): order lookups per visitor and per site, per hour. */
    RATE_LIMIT_ORDER_LOOKUPS_PER_VISITOR_HOUR: count(5),
    RATE_LIMIT_ORDER_LOOKUPS_PER_SITE_HOUR: count(50),
    /** `host:port` values an order-lookup URL may use although private. Local demo only. */
    ORDER_LOOKUP_ALLOW_PRIVATE_HOSTS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((h) => h.trim())
          .filter(Boolean),
      ),
    /** Langfuse traces (B-11, ADR 0012). Both keys or neither; without them nothing is traced. */
    LANGFUSE_PUBLIC_KEY: optionalText,
    LANGFUSE_SECRET_KEY: optionalText,
    /** The EU region (data-protection.md §2). */
    LANGFUSE_BASE_URL: z.preprocess(unsetIfEmpty, z.url().default('https://cloud.langfuse.com')),
    /** Shown in Langfuse; separates local runs from the pilot. */
    LANGFUSE_ENVIRONMENT: z.preprocess(unsetIfEmpty, z.string().default('development')),
    /** Share of traces that carry the redacted question, answer and tool arguments (ASSUMPTION). */
    TRACE_BODY_SAMPLE_RATE: z.preprocess(
      unsetIfEmpty,
      z.coerce.number().min(0).max(1).default(0.1),
    ),
    /**
     * Merchant dashboard (B-12, ADR 0013). Both or neither: without them the merchant API and sign-in
     * are off, and the chat API works as before. The auth user can use the `auth` schema only.
     */
    DATABASE_AUTH_URL: z.preprocess(unsetIfEmpty, z.url().optional()),
    /** At least 32 characters. Signs session cookies; changing it signs every merchant out. */
    BETTER_AUTH_SECRET: z.preprocess(unsetIfEmpty, z.string().min(32).optional()),
    /**
     * The dashboard's public address. The dashboard serves `/api/auth` and `/v1/merchant` from this
     * API (Vite proxy locally, the reverse proxy in production), so cookies stay first-party.
     */
    BETTER_AUTH_URL: z.preprocess(unsetIfEmpty, z.url().default('http://127.0.0.1:5174')),
    /** Locally Mailpit (`docker compose up`), which keeps every e-mail on this machine. */
    SMTP_URL: z.preprocess(unsetIfEmpty, z.url().default('smtp://127.0.0.1:11025')),
    MAIL_FROM: z.preprocess(
      unsetIfEmpty,
      z.string().default('E-shop chat <noreply@eshop-chat.local>'),
    ),
    /** For the script tag the dashboard shows: where shops load the widget from. */
    WIDGET_SCRIPT_URL: z.preprocess(
      unsetIfEmpty,
      z.url().default('http://127.0.0.1:5173/widget.js'),
    ),
    /** The chat API's public address, for the script tag and the shop's CSP `connect-src`. */
    API_PUBLIC_URL: z.preprocess(unsetIfEmpty, z.url().default('http://127.0.0.1:8787')),
    /** Multiplies the sign-in and sign-up limits; browser tests only. Must be 1 in production. */
    AUTH_RATE_LIMIT_FACTOR: z.coerce.number().int().min(1).max(10_000).default(1),
    NODE_ENV: z.string().optional(),
  })
  .refine((c) => c.ANSWER_MODEL !== 'claude' || !!c.ANTHROPIC_API_KEY, {
    path: ['ANTHROPIC_API_KEY'],
    message: 'required with ANSWER_MODEL=claude',
  })
  .refine((c) => c.NODE_ENV !== 'production' || c.ORDER_LOOKUP_ALLOW_PRIVATE_HOSTS.length === 0, {
    path: ['ORDER_LOOKUP_ALLOW_PRIVATE_HOSTS'],
    message: 'must be empty in production',
  })
  .refine((c) => !c.LANGFUSE_PUBLIC_KEY === !c.LANGFUSE_SECRET_KEY, {
    path: ['LANGFUSE_SECRET_KEY'],
    message: 'set both LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY, or neither',
  })
  .refine((c) => !c.DATABASE_AUTH_URL === !c.BETTER_AUTH_SECRET, {
    path: ['BETTER_AUTH_SECRET'],
    message: 'set both DATABASE_AUTH_URL and BETTER_AUTH_SECRET, or neither',
  })
  .refine(
    (c) =>
      c.NODE_ENV !== 'production' ||
      !c.BETTER_AUTH_SECRET ||
      c.BETTER_AUTH_URL.startsWith('https:'),
    {
      path: ['BETTER_AUTH_URL'],
      message: 'must use https in production',
    },
  )
  .refine((c) => c.NODE_ENV !== 'production' || c.AUTH_RATE_LIMIT_FACTOR === 1, {
    path: ['AUTH_RATE_LIMIT_FACTOR'],
    message: 'must be 1 in production',
  })
  .refine((c) => !c.TURNSTILE_SITE_KEY === !c.TURNSTILE_SECRET_KEY, {
    path: ['TURNSTILE_SECRET_KEY'],
    message: 'set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY, or neither',
  });

export type Config = z.infer<typeof ConfigSchema>;

/** Validates the environment at startup. The error names the variables but never shows values. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = ConfigSchema.safeParse(env);
  if (result.success) return result.data;
  const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  throw new Error(`Invalid configuration (see .env.example)\n${problems.join('\n')}`);
}
