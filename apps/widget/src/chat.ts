import type { ProductCard } from '@eshop-chat/contracts';
import { type ChatApi, RequestError } from './api.ts';
import { safeUrl } from './safe-url.ts';
import { readStream } from './sse.ts';
import type {
  Activity,
  AssistantMessage,
  ChatEvents,
  FailureReason,
  Message,
  Session,
  Source,
} from './types.ts';

/** Same as MAX_MESSAGE_LENGTH in the contracts; importing it would pull Zod into the bundle. */
export const MAX_LENGTH = 1000;

export interface ChatState {
  open: boolean;
  /**
   * `unavailable`: this website may not use the chat, or the shop is suspended. `challenge`: the
   * shopper is solving a bot check before the session starts (B-08).
   */
  connection: 'idle' | 'connecting' | 'challenge' | 'ready' | 'error' | 'unavailable';
  session?: Session;
  conversationId?: string;
  messages: Message[];
}

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

type Emit = <K extends keyof ChatEvents>(event: K, data: ChatEvents[K]) => void;

/** Chat logic without any UI. Every change produces a new state object. */
export class Chat {
  state: ChatState = { open: false, connection: 'idle', messages: [] };
  readonly #api: ChatApi;
  readonly #storage: Storage | undefined;
  readonly #storageKey: string;
  readonly #emit: Emit;
  readonly #solveChallenge: ((siteKey: string) => Promise<string>) | undefined;
  readonly #listeners = new Set<() => void>();
  #running: AbortController | undefined;
  #connecting: Promise<Session> | undefined;

  constructor(options: {
    api: ChatApi;
    siteKey: string;
    /** The tab's session storage: the chat follows the shopper between pages and ends with the tab. */
    storage: Storage | undefined;
    emit: Emit;
    /** Shows the bot check and resolves with its token. Without it, a challenge is a failure. */
    solveChallenge?: (siteKey: string) => Promise<string>;
    /**
     * Who is signed in on the shop ('' for nobody, B-10). A saved chat belongs to one sign-in: after a
     * log-out or another log-in it is dropped, so its token never carries the wrong customer.
     */
    identity?: string;
  }) {
    this.#api = options.api;
    this.#solveChallenge = options.solveChallenge;
    this.#storage = options.storage;
    const base = `eshop-chat:${options.siteKey}`;
    this.#storageKey = options.identity ? `${base}:${options.identity}` : base;
    this.#forgetOtherSignIns(base);
    this.#emit = options.emit;
    this.#restore();
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get busy(): boolean {
    return this.#running !== undefined;
  }

  open(): void {
    if (this.state.open) return;
    this.#set({ open: true });
    this.#emit('open', undefined);
    void this.connect();
  }

  close(): void {
    if (!this.state.open) return;
    this.#set({ open: false });
    this.#emit('close', undefined);
  }

  /** Starts a session when the shopper opens the chat, not on every page view. */
  async connect(): Promise<void> {
    await this.#session().catch(() => {});
  }

  async send(input: string): Promise<void> {
    const text = input.trim().slice(0, MAX_LENGTH);
    if (!text || this.busy) return;
    this.#set({ messages: [...this.state.messages, { role: 'user', id: newId(), text }] });
    this.#emit('message', { role: 'user', text });
    await this.#answer(text);
  }

  /** Asks the last question again after a failure. */
  async retry(): Promise<void> {
    const last = this.state.messages.at(-1);
    const question = this.state.messages.findLast((m) => m.role === 'user');
    if (this.busy || last?.role !== 'assistant' || last.state !== 'failed' || !question) return;
    this.#set({ messages: this.state.messages.slice(0, -1) });
    await this.#answer(question.text);
  }

  stop(): void {
    this.#running?.abort();
  }

  newConversation(): void {
    this.stop();
    this.#running = undefined;
    const { conversationId: _, ...rest } = this.state;
    this.state = { ...rest, messages: [] };
    this.#changed();
  }

  async rate(messageId: string, feedback: 'up' | 'down' | null): Promise<void> {
    const message = this.state.messages.find((m) => m.id === messageId);
    if (message?.role !== 'assistant' || !message.canRate) return;
    const before = message.feedback ?? null;
    this.#update(messageId, { feedback });
    try {
      const session = await this.#session();
      await this.#api.sendFeedback(session.token, messageId, { feedback });
    } catch {
      this.#update(messageId, { feedback: before });
    }
  }

  async #answer(text: string): Promise<void> {
    const run = new AbortController();
    this.#running = run;
    let id = newId();
    const started: AssistantMessage = {
      role: 'assistant',
      id,
      text: '',
      products: [],
      sources: [],
      state: 'streaming',
      canRate: false,
    };
    this.#set({ messages: [...this.state.messages, started] });
    // After "new conversation" this run is no longer current and must not touch the state.
    const update = (change: Partial<AssistantMessage>) => {
      if (this.#running === run) this.#update(id, change);
    };

    try {
      const body = await this.#request(text, run.signal);
      let answer = '';
      let products: ProductCard[] = [];
      let sources: Source[] = [];
      let finished = false;
      let streamError: FailureReason = 'failed';
      for await (const part of readStream(body)) {
        if (run.signal.aborted) break;
        if (part.type === 'start') {
          const { conversationId } = part.messageMetadata as { conversationId: string };
          if (this.#running === run) this.#set({ conversationId });
          update({ id: String(part.messageId), canRate: true });
          id = String(part.messageId);
        } else if (part.type === 'data-status') {
          const activity = (part.data as { activity?: string } | undefined)?.activity;
          if (activity && isActivity(activity)) update({ activity });
        } else if (part.type === 'text-delta') {
          answer += part.delta;
          update({ text: answer, activity: undefined });
        } else if (part.type === 'data-products') {
          products = [...products, ...(part.data as ProductCard[]).filter((p) => safeUrl(p.url))];
          update({ products });
        } else if (part.type === 'source-url') {
          const url = safeUrl(part.url);
          if (url) {
            const title = String(part.title ?? url);
            sources = [...sources, { id: String(part.sourceId), url, title }];
            update({ sources });
          }
        } else if (part.type === 'finish') finished = true;
        else if (part.type === 'error') {
          streamError = part.errorText === 'answer_timeout' ? 'timeout' : 'failed';
          break;
        }
      }
      if (run.signal.aborted) update({ state: 'stopped', activity: undefined });
      else if (finished) {
        update({ state: 'done', activity: undefined });
        if (this.#running === run) this.#emit('message', { role: 'assistant', text: answer });
      } else update({ state: 'failed', error: streamError, activity: undefined });
    } catch (error) {
      if (run.signal.aborted) update({ state: 'stopped', activity: undefined });
      else update({ state: 'failed', error: failureOf(error), activity: undefined });
    } finally {
      if (this.#running === run) {
        this.#running = undefined;
        this.#changed();
      }
    }
  }

  /** Sends the question; recovers once from an expired session or a lost conversation. */
  async #request(text: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const attempt = async () => {
      const session = await this.#session();
      const { conversationId } = this.state;
      const message = conversationId ? { text, conversationId } : { text };
      return this.#api.sendMessage(session.token, message, signal);
    };
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof RequestError) || ![401, 404].includes(error.status)) throw error;
      this.#forgetSession();
      return attempt();
    }
  }

  async #session(): Promise<Session> {
    const { session } = this.state;
    const left = session ? Date.parse(session.expiresAt) - Date.now() : 0;
    if (session && left > 60_000) return session;
    this.#connecting ??= this.#connect(left > 0 ? session?.token : undefined).finally(() => {
      this.#connecting = undefined;
    });
    return this.#connecting;
  }

  async #connect(refreshToken: string | undefined): Promise<Session> {
    if (!this.state.session) this.#set({ connection: 'connecting' });
    try {
      let session = refreshToken
        ? await this.#api.refreshSession(refreshToken).catch(() => undefined)
        : undefined;
      if (!session) {
        this.#forgetSession();
        session = await this.#createSession();
      }
      this.#set({ session, connection: 'ready' });
      return session;
    } catch (error) {
      // A bot check that was not passed can be tried again; a refused website cannot.
      const blocked =
        error instanceof RequestError &&
        error.status === 403 &&
        error.code !== 'challenge_required';
      this.#set({ connection: blocked ? 'unavailable' : 'error' });
      throw error;
    }
  }

  /** Creates a session; when the API asks for a bot check, shows it once and tries again. */
  async #createSession(): Promise<Session> {
    try {
      return await this.#api.createSession();
    } catch (error) {
      const challenge = error instanceof RequestError ? error.challenge : undefined;
      if (!challenge || !this.#solveChallenge) throw error;
      this.#set({ connection: 'challenge' });
      const token = await this.#solveChallenge(challenge.siteKey);
      this.#set({ connection: 'connecting' });
      return this.#api.createSession(token);
    }
  }

  /**
   * A new session is a new visitor, who cannot continue the old conversation. The old messages stay
   * readable, and a note tells the shopper that the assistant no longer remembers them.
   */
  #forgetSession(): void {
    const { session: _s, conversationId, ...rest } = this.state;
    let messages = rest.messages.map((m) =>
      m.role === 'assistant' ? { ...m, canRate: false } : m,
    );
    if (conversationId) {
      // Before the question that is being sent now.
      const pending = messages.at(-1)?.role === 'assistant' && this.busy ? 2 : 0;
      const split = messages.length - pending;
      const note: Message = { role: 'note', id: newId() };
      messages = [...messages.slice(0, split), note, ...messages.slice(split)] as typeof messages;
    }
    this.state = { ...rest, messages };
    this.#changed();
  }

  #update(id: string, change: Partial<AssistantMessage>): void {
    this.#set({
      messages: this.state.messages.map((m) =>
        m.id === id && m.role === 'assistant' ? { ...m, ...change } : m,
      ),
    });
  }

  #set(change: Partial<ChatState>): void {
    this.state = { ...this.state, ...change };
    this.#changed();
  }

  #changed(): void {
    this.#save();
    for (const listener of this.#listeners) listener();
  }

  #save(): void {
    const { open, session, conversationId, messages } = this.state;
    try {
      this.#storage?.setItem(
        this.#storageKey,
        JSON.stringify({ open, session, conversationId, messages }),
      );
    } catch {
      // Full or blocked storage: the chat works, but does not survive a page change.
    }
  }

  #forgetOtherSignIns(base: string): void {
    try {
      const storage = this.#storage;
      if (!storage) return;
      const stale: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key && (key === base || key.startsWith(`${base}:`)) && key !== this.#storageKey) {
          stale.push(key);
        }
      }
      for (const key of stale) storage.removeItem(key);
    } catch {
      // Blocked storage: nothing was saved either.
    }
  }

  #restore(): void {
    try {
      const saved = JSON.parse(this.#storage?.getItem(this.#storageKey) ?? 'null');
      if (!saved || !Array.isArray(saved.messages)) return;
      this.state = {
        ...saved,
        connection: saved.session ? 'ready' : 'idle',
        // An answer that was streaming when the page changed is gone.
        messages: saved.messages.map((m: Message) =>
          m.role === 'assistant' && m.state === 'streaming' ? { ...m, state: 'stopped' } : m,
        ),
      };
    } catch {
      // Unreadable: start fresh.
    }
  }
}

const newId = () => `local-${Math.random().toString(36).slice(2)}`;

const ACTIVITIES: readonly string[] = [
  'searching_products',
  'checking_product',
  'searching_pages',
] satisfies Activity[];
const isActivity = (value: string): value is Activity => ACTIVITIES.includes(value);

function failureOf(error: unknown): FailureReason {
  if (!(error instanceof RequestError)) return 'failed';
  if (error.code === 'budget_exhausted') return 'paused';
  return [429, 503].includes(error.status) ? 'busy' : 'failed';
}
