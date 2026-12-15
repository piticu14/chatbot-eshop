import type { Context } from 'hono';
import { z } from 'zod';
import { ApiError } from './errors.ts';

/** Reads and validates a JSON body. Without a schema, the caller validates. */
export async function readBody<S extends z.ZodType = z.ZodUnknown>(
  c: Context,
  schema?: S,
): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'invalid_request', 'The request body must be JSON');
  }
  const result = (schema ?? z.unknown()).safeParse(body);
  if (result.success) return result.data as z.output<S>;
  const problems = result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`);
  throw new ApiError(400, 'invalid_request', problems.join('; '));
}
