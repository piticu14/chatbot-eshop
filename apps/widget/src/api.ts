import type {
  ApiErrorCode,
  Challenge,
  CreateSessionRequest,
  CustomerIdentity,
  FeedbackRequest,
  SendMessageRequest,
} from '@eshop-chat/contracts';
import type { Session } from './types.ts';

export class RequestError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode | undefined;
  /** With `challenge_required`: what to show the shopper. */
  readonly challenge: Challenge | undefined;

  constructor(status: number, code?: ApiErrorCode, challenge?: Challenge) {
    super(`Chat request failed: ${status}`);
    this.status = status;
    this.code = code;
    this.challenge = challenge;
  }
}

export interface ChatApi {
  /** `challengeToken`: a solved challenge, after `challenge_required`. */
  createSession(challengeToken?: string): Promise<Session>;
  refreshSession(token: string): Promise<Session>;
  sendMessage(
    token: string,
    message: SendMessageRequest,
    signal: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>>;
  sendFeedback(token: string, messageId: string, body: FeedbackRequest): Promise<void>;
}

export function createApi(apiUrl: string, siteKey: string, customer?: CustomerIdentity): ChatApi {
  let signedIn = customer;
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
    throw new RequestError(response.status, error?.error?.code, error?.error?.challenge);
  };
  return {
    async createSession(challengeToken) {
      const body = (who: CustomerIdentity | undefined): CreateSessionRequest => ({
        siteKey,
        ...(challengeToken ? { challengeToken } : {}),
        ...(who ? { customer: who } : {}),
      });
      try {
        return await (await post('/v1/chat/sessions', body(signedIn))).json();
      } catch (error) {
        // The shop's signature is wrong or expired: chat without the sign-in rather than not at all.
        if (!(error instanceof RequestError && error.code === 'customer_not_verified')) throw error;
        console.warn('EshopChat: the customer signature was refused; chatting without sign-in');
        signedIn = undefined;
        return (await post('/v1/chat/sessions', body(undefined))).json();
      }
    },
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
