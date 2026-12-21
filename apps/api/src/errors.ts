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

/** Logs what failed by error type and code, never the message (now in the shared logger, B-11). */
export { logError } from '@eshop-chat/observability';
