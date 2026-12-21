import { z } from 'zod';

const ConfigSchema = z
  .object({
    NODE_ENV: z.string().optional(),
    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),
    /** 32 bytes in base64. Create with `pnpm --filter api keys`. */
    SECRETS_ENCRYPTION_KEY: z.base64().min(1),
    SYNC_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(4),
    INDEX_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
    /** How often to look for due syncs, waiting index work and budget e-mails. */
    SCAN_EVERY_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
    QDRANT_URL: z.url(),
    QDRANT_API_KEY: z.string().optional(),
    QDRANT_COLLECTION: z.string().optional(),
    VOYAGE_API_KEY: z.string().optional(),
    EMBEDDING_MODEL: z.string().optional(),
    /**
     * Budget e-mails to merchants (B-12): the merchant-account user, to find the shop's owners.
     * Without it, budget warnings are not e-mailed (Grafana still alerts the operator).
     */
    DATABASE_AUTH_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
    SMTP_URL: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.url().default('smtp://127.0.0.1:11025'),
    ),
    MAIL_FROM: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.string().default('E-shop chat <noreply@eshop-chat.local>'),
    ),
    /** The dashboard, linked from the e-mails. */
    BETTER_AUTH_URL: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.url().default('http://127.0.0.1:5174'),
    ),
    /** `host:port` values that syncs may reach although they are private. Local development only. */
    SYNC_ALLOW_PRIVATE_HOSTS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((h) => h.trim())
          .filter(Boolean),
      ),
  })
  .refine((c) => c.NODE_ENV !== 'production' || c.SYNC_ALLOW_PRIVATE_HOSTS.length === 0, {
    path: ['SYNC_ALLOW_PRIVATE_HOSTS'],
    message: 'must be empty in production',
  })
  .refine((c) => c.NODE_ENV !== 'production' || !!c.VOYAGE_API_KEY, {
    path: ['VOYAGE_API_KEY'],
    message: 'is required in production',
  });
export type Config = z.infer<typeof ConfigSchema>;

/** Validates the environment at startup. The error names the variables but never shows values. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = ConfigSchema.safeParse(env);
  if (result.success) return result.data;
  const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  throw new Error(`Invalid configuration (see .env.example)\n${problems.join('\n')}`);
}
