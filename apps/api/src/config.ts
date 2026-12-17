import { z } from 'zod';

const perMinute = (fallback: number) => z.coerce.number().int().positive().default(fallback);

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
    RATE_LIMIT_SESSIONS_PER_IP: perMinute(20),
    RATE_LIMIT_MESSAGES_PER_VISITOR: perMinute(10),
    RATE_LIMIT_MESSAGES_PER_IP: perMinute(30),
    RATE_LIMIT_MESSAGES_PER_TENANT: perMinute(300),
    RATE_LIMIT_PUSH_PER_SITE: perMinute(600),
    RATE_LIMIT_PUSH_PER_IP: perMinute(600),
  })
  .refine((c) => c.ANSWER_MODEL !== 'claude' || !!c.ANTHROPIC_API_KEY, {
    path: ['ANTHROPIC_API_KEY'],
    message: 'required with ANSWER_MODEL=claude',
  });

export type Config = z.infer<typeof ConfigSchema>;

/** Validates the environment at startup. The error names the variables but never shows values. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = ConfigSchema.safeParse(env);
  if (result.success) return result.data;
  const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  throw new Error(`Invalid configuration (see .env.example)\n${problems.join('\n')}`);
}
