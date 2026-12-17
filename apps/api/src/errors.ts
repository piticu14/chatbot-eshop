import type { ApiErrorCode, ApiErrorResponse, Challenge } from '@eshop-chat/contracts';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ApiErrorCode;
  readonly headers: Record<string, string>;
  challenge?: Challenge;

  constructor(
    status: ContentfulStatusCode,
    code: ApiErrorCode,
    message: string,
    headers: Record<string, string> = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }

  toBody(): ApiErrorResponse {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.challenge ? { challenge: this.challenge } : {}),
      },
    };
  }
}

/**
 * Logs what failed without the error message: database errors carry the query parameters, which
 * include what the shopper wrote.
 */
export function logError(context: string, error: unknown): void {
  const codes: string[] = [];
  for (let e = error; e instanceof Error && codes.length < 5; e = e.cause) {
    codes.push('code' in e ? `${e.name}(${String(e.code)})` : e.name);
  }
  console.error(`${context}: ${codes.join(' < ') || 'unknown error'}`);
}
