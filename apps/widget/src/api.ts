import type {
  ApiErrorCode,
  CreateSessionRequest,
  FeedbackRequest,
  SendMessageRequest,
} from '@eshop-chat/contracts';
import type { Session } from './types.ts';

export class RequestError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode | undefined;

  constructor(status: number, code?: ApiErrorCode) {
    super(`Chat request failed: ${status}`);
    this.status = status;
    this.code = code;
  }
}

export interface ChatApi {
  createSession(): Promise<Session>;
  refreshSession(token: string): Promise<Session>;
  sendMessage(
    token: string,
    message: SendMessageRequest,
    signal: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>>;
  sendFeedback(token: string, messageId: string, body: FeedbackRequest): Promise<void>;
}

export function createApi(apiUrl: string, siteKey: string): ChatApi {
  const post = async (path: string, body: unknown, token?: string, signal?: AbortSignal) => {
    const response = await fetch(new URL(path, apiUrl), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      credentials: 'omit',
      signal: signal ?? null,
    });
    if (response.ok) return response;
    const error = await response.json().catch(() => undefined);
    throw new RequestError(response.status, error?.error?.code);
  };
  return {
    createSession: async () =>
      (await post('/v1/chat/sessions', { siteKey } satisfies CreateSessionRequest)).json(),
    refreshSession: async (token) => (await post('/v1/chat/sessions/refresh', {}, token)).json(),
    async sendMessage(token, message, signal) {
      const { body } = await post('/v1/chat/messages', message, token, signal);
      if (!body) throw new RequestError(0);
      return body;
    },
    async sendFeedback(token, messageId, body) {
      await post(`/v1/chat/messages/${encodeURIComponent(messageId)}/feedback`, body, token);
    },
  };
}
