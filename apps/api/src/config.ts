import { z } from 'zod';

const ConfigSchema = z.object({
  API_HOST: z.string().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
});

export type Config = z.infer<typeof ConfigSchema>;

/** Validates the environment at startup, so a bad value fails before the server listens. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return ConfigSchema.parse(env);
}
