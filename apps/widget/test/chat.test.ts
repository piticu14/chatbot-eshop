import { MAX_MESSAGE_LENGTH } from '@eshop-chat/contracts';
import { describe, expect, it, vi } from 'vitest';
import { readAccent } from '../src/accent.ts';
import { type ChatApi, RequestError } from '../src/api.ts';
import { Chat, MAX_LENGTH } from '../src/chat.ts';
import { readStream } from '../src/sse.ts';
import type { AssistantMessage, Session } from '../src/types.ts';

const session = (minutes = 30, token = 'token'): Session => ({
  token,
  expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
  site: { shopName: 'Shop', locale: 'cs', handover: {} },
});

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const bytes = chunks.map((c) => new TextEncoder().encode(c));
  return new ReadableStream({
    pull(controller) {
      const next = bytes.shift();
      if (next) controller.enqueue(next);
      else controller.close();
    },
  });
}
const sse = (...parts: object[]) =>
  streamOf(...parts.map((p) => `data: ${JSON.stringify(p)}\n\n`), 'data: [DONE]\n\n');
const start = (n: number) => ({
  type: 'start',
  messageId: `msg_${n}`,
  messageMetadata: { conversationId: `conv_${n}` },
});
const answer = (n: number) =>
  sse(start(n), { type: 'text-delta', id: 't', delta: `A${n}` }, { type: 'finish' });

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size;
    },
  };
}

function setup(api: Partial<ChatApi> = {}, storage = memoryStorage(), identity = '') {
  let n = 0;
  const full = {
    createSession: vi.fn(async () => session()),
    refreshSession: vi.fn(async () => session(30, 'refreshed')),
    sendMessage: vi.fn(async () => answer(++n)),
    sendFeedback: vi.fn(async () => {}),
    ...api,
  } as { [K in keyof ChatApi]: ReturnType<typeof vi.fn> & ChatApi[K] };
  const emit = vi.fn();
  const chat = new Chat({ api: full, siteKey: 'k', storage, emit, identity });
  return { chat, api: full, emit, storage };
}
const last = (chat: Chat) => chat.state.messages.at(-1) as AssistantMessage;

it('uses the same length limit as the API', () => {
  expect(MAX_LENGTH).toBe(MAX_MESSAGE_LENGTH);
});

describe('readStream', () => {
  it('handles events and characters split between chunks, comments and CRLF', async () => {
    const bytes = new TextEncoder().encode(
      ': keep-alive\n\ndata: {"type":"a","t":"ř"}\r\n\r\ndata: {"type":"b"}\n\ndata: [DONE]\n\n',
    );
    const single = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        controller.close();
      },
    });
    const parts = [];
    for await (const part of readStream(single)) parts.push(part);
    expect(parts).toEqual([{ type: 'a', t: 'ř' }, { type: 'b' }]);
  });
});

describe('Chat', () => {
  it('sends, stores the answer and continues the conversation', async () => {
    const { chat, api, emit } = setup();
    await chat.send('  Q1 ');
    await chat.send('Q2');
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(api.sendMessage.mock.calls.map((c) => c[1])).toEqual([
      { text: 'Q1' },
      { text: 'Q2', conversationId: 'conv_1' },
    ]);
    expect(last(chat)).toMatchObject({ id: 'msg_2', text: 'A2', state: 'done', canRate: true });
    expect(emit).toHaveBeenCalledWith('message', { role: 'assistant', text: 'A1' });
  });

  it('treats a stream that ends early as a failure', async () => {
    const { chat } = setup({
      sendMessage: async () => sse(start(1), { type: 'text-delta', id: 't', delta: 'půl' }),
    });
    await chat.send('Q');
    expect(last(chat)).toMatchObject({ text: 'půl', state: 'failed', error: 'failed' });
  });

  it('refreshes a session that is about to expire', async () => {
    const { chat, api } = setup({ createSession: vi.fn(async () => session(0.5)) });
    await chat.connect();
    await chat.send('Q');
    expect(api.refreshSession).toHaveBeenCalledWith('token');
    expect(api.sendMessage.mock.calls[0]?.[0]).toBe('refreshed');
  });

  it('starts over after an expired session and tells the shopper', async () => {
    const { chat, api } = setup();
    await chat.send('Q1');
    api.sendMessage.mockRejectedValueOnce(new RequestError(401, 'token_expired'));
    await chat.send('Q2');
    expect(api.createSession).toHaveBeenCalledTimes(2);
    expect(api.sendMessage.mock.calls.at(-1)?.[1]).toEqual({ text: 'Q2' });
    expect(chat.state.messages.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'note',
      'user',
      'assistant',
    ]);
    expect(chat.state.messages[1]).toMatchObject({ canRate: false });
    expect(last(chat)).toMatchObject({ state: 'done', canRate: true });
  });

  it('gives up after one recovery', async () => {
    const { chat, api } = setup();
    api.sendMessage.mockRejectedValue(new RequestError(401, 'invalid_token'));
    await chat.send('Q');
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
    expect(last(chat).state).toBe('failed');
  });

  it('marks the chat unavailable on 403', async () => {
    const { chat } = setup({ createSession: () => Promise.reject(new RequestError(403)) });
    await chat.connect();
    expect(chat.state.connection).toBe('unavailable');
  });

  it('ignores a running answer after "new conversation"', async () => {
    const { chat } = setup();
    const running = chat.send('Q');
    chat.newConversation();
    await running;
    expect(chat.state.messages).toEqual([]);
    expect(chat.state.conversationId).toBeUndefined();
    expect(chat.busy).toBe(false);
  });

  it('restores the chat on the next page', async () => {
    const { chat, storage } = setup();
    await chat.send('Q1');
    const next = setup({}, storage);
    expect(next.chat.state.messages).toEqual(chat.state.messages);
    await next.chat.send('Q2');
    expect(next.api.createSession).not.toHaveBeenCalled();
    expect(next.api.sendMessage.mock.calls[0]?.[1]).toMatchObject({ conversationId: 'conv_1' });
  });

  it('drops the saved chat after a log-in, log-out or another customer (B-10)', async () => {
    const storage = memoryStorage();
    const anonymous = setup({}, storage);
    await anonymous.chat.send('Q1');
    // Signed in now: the anonymous chat and its token are not reused, and are removed.
    const jana = setup({}, storage, 'cust-1001.1766000000');
    expect(jana.chat.state.messages).toEqual([]);
    expect(storage.getItem('eshop-chat:k')).toBeNull();
    await jana.chat.send('Q2');
    expect(jana.api.createSession).toHaveBeenCalledTimes(1);
    // The same sign-in on the next page keeps its chat.
    expect(setup({}, storage, 'cust-1001.1766000000').chat.state.messages).toHaveLength(2);
    // Logged out, or another customer: a fresh chat, the old one removed.
    expect(setup({}, storage, '').chat.state.messages).toEqual([]);
    expect(storage.length).toBe(0);
  });

  it('works when storage is blocked or damaged', async () => {
    const blocked = {
      getItem: () => '{broken',
      setItem: () => {
        throw new Error('QuotaExceeded');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
      key: () => null,
      length: 0,
    };
    const { chat } = setup({}, blocked);
    await chat.send('Q');
    expect(last(chat).state).toBe('done');
  });

  it('takes a rating back when it could not be saved', async () => {
    const { chat } = setup({ sendFeedback: () => Promise.reject(new RequestError(503)) });
    await chat.send('Q');
    await chat.rate('msg_1', 'up');
    expect(last(chat).feedback).toBeNull();
  });
});

it('picks readable text for the shop colour and ignores anything else', () => {
  expect(readAccent('#ffd400')).toEqual({
    color: '#ffd400',
    text: '#000000',
    link: '#1d4ed8',
  });
  expect(readAccent('#22402f')).toEqual({
    color: '#22402f',
    text: '#ffffff',
    link: '#22402f',
  });
  for (const bad of ['red', '#fff', '#22402f;x:1', undefined])
    expect(readAccent(bad)).toBeUndefined();
});

describe('guardrails (B-08)', () => {
  it('shows what is being looked up until the first word, without storing it', async () => {
    const seen: (string | undefined)[] = [];
    const { chat } = setup({
      sendMessage: vi.fn(async () =>
        sse(
          start(1),
          { type: 'data-status', data: { activity: 'searching_products' }, transient: true },
          { type: 'data-status', data: { activity: 'not-a-known-activity' }, transient: true },
          { type: 'text-delta', id: 't', delta: 'Mám' },
          { type: 'finish' },
        ),
      ),
    });
    chat.subscribe(() => {
      const m = chat.state.messages.at(-1);
      if (m?.role === 'assistant') seen.push(m.activity);
    });
    await chat.send('Boty?');
    expect(seen).toContain('searching_products');
    expect(last(chat)).toMatchObject({ state: 'done', text: 'Mám' });
    expect(last(chat).activity).toBeUndefined();
  });

  it('tells the shopper that the assistant is paused when the budget is used up', async () => {
    const { chat } = setup({
      sendMessage: () => Promise.reject(new RequestError(503, 'budget_exhausted')),
    });
    await chat.send('Q');
    expect(last(chat)).toMatchObject({ state: 'failed', error: 'paused' });
  });

  it('reports a timeout from the stream as its own failure', async () => {
    const { chat } = setup({
      sendMessage: vi.fn(async () =>
        sse(
          start(1),
          { type: 'text-delta', id: 't', delta: 'Hledám' },
          { type: 'error', errorText: 'answer_timeout' },
        ),
      ),
    });
    await chat.send('Q');
    expect(last(chat)).toMatchObject({ state: 'failed', error: 'timeout', text: 'Hledám' });
  });

  it('solves a challenge once and sends its token with the new session', async () => {
    const challenge = { provider: 'turnstile' as const, siteKey: '1x00000000000000000000AA' };
    const createSession = vi.fn(async (token?: string) => {
      if (!token) throw new RequestError(403, 'challenge_required', challenge);
      return session();
    });
    const states: string[] = [];
    const solveChallenge = vi.fn(async () => {
      states.push(chat.state.connection);
      return 'solved-token';
    });
    const storage = memoryStorage();
    const api = {
      createSession,
      refreshSession: vi.fn(),
      sendMessage: vi.fn(async () => answer(1)),
      sendFeedback: vi.fn(),
    } as unknown as ChatApi;
    const chat = new Chat({ api, siteKey: 'k', storage, emit: vi.fn(), solveChallenge });
    await chat.connect();
    expect(solveChallenge).toHaveBeenCalledWith('1x00000000000000000000AA');
    expect(states).toEqual(['challenge']);
    expect(createSession.mock.calls).toEqual([[], ['solved-token']]);
    expect(chat.state.connection).toBe('ready');
  });

  it('shows a connection error that can be retried when the challenge fails', async () => {
    const challenge = { provider: 'turnstile' as const, siteKey: 'sk' };
    const createSession = vi.fn(async () => {
      throw new RequestError(403, 'challenge_required', challenge);
    });
    // Without a solver, and with one that fails: not "this website may not use the chat".
    const { chat } = setup({ createSession });
    await chat.connect();
    expect(chat.state.connection).toBe('error');

    const failing = new Chat({
      api: { createSession, refreshSession: vi.fn(), sendMessage: vi.fn(), sendFeedback: vi.fn() },
      siteKey: 'k',
      storage: memoryStorage(),
      emit: vi.fn(),
      solveChallenge: () => Promise.reject(new Error('Challenge failed')),
    });
    await failing.connect();
    expect(failing.state.connection).toBe('error');
  });
});
