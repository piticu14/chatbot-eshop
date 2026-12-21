import type { z } from 'zod';

/** An error from the merchant API, with its code (`not_signed_in`, `forbidden`, …). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Calls `/v1/merchant/*` with the session cookie and checks the answer against the contract. */
export async function api<S extends z.ZodType>(
  path: string,
  schema: S | null,
  init: { method?: string; body?: unknown } = {},
): Promise<z.output<S>> {
  const response = await fetch(`/v1/merchant${path}`, {
    method: init.method ?? 'GET',
    credentials: 'same-origin',
    headers: init.body === undefined ? {} : { 'content-type': 'application/json' },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    throw new ApiError(
      response.status,
      body?.error?.code ?? 'internal_error',
      body?.error?.message ?? response.statusText,
    );
  }
  if (!schema || response.status === 202 || response.status === 204) {
    return undefined as z.output<S>;
  }
  return schema.parse(await response.json());
}
