import type { CustomerIdentity } from '@eshop-chat/contracts';
import { render } from 'preact';
import { readAccent } from './accent.ts';
import { createApi } from './api.ts';
import { App } from './app.tsx';
import { Chat } from './chat.ts';
import { Emitter } from './emitter.ts';
import { CSS } from './styles.ts';
import { createChallengeSolver } from './turnstile.ts';
import type { ChatEvents } from './types.ts';

export type { ChatEvents } from './types.ts';

export interface InitOptions {
  siteKey: string;
  /** Where the chat API runs. */
  apiUrl: string;
  /** `cs` or `en`. Default: the shop's language. */
  locale?: string;
  /** Main colour as `#rrggbb`. */
  accent?: string;
  /**
   * A customer signed in on the shop, signed on the shop's server with the site secret (B-10, see
   * docs/integration-guide). Lets the assistant show this customer's orders.
   */
  customer?: CustomerIdentity;
}

const emitter = new Emitter();
let chat: Chat | undefined;

export function init(options: InitOptions): void {
  if (chat) {
    console.warn('EshopChat: already started');
    return;
  }
  if (!options.siteKey || !options.apiUrl)
    throw new Error('EshopChat: siteKey and apiUrl are required');
  const root = createRoot();
  chat = new Chat({
    api: createApi(options.apiUrl, options.siteKey, options.customer),
    siteKey: options.siteKey,
    identity: options.customer ? `${options.customer.id}.${options.customer.issuedAt}` : '',
    storage: tabStorage(),
    emit: (event, data) => emitter.emit(event, data),
    solveChallenge: createChallengeSolver(root.host as HTMLElement),
  });
  render(
    <App
      chat={chat}
      emitter={emitter}
      locale={options.locale}
      accent={readAccent(options.accent)}
    />,
    root,
  );
}

export function open(): void {
  chat?.open();
}

export function close(): void {
  chat?.close();
}

/** Listens to chat events; works before `init()` too. Returns a function that stops listening. */
export function on<K extends keyof ChatEvents>(
  event: K,
  handler: (data: ChatEvents[K]) => void,
): () => void {
  return emitter.on(event, handler);
}

const HOST_STYLE = {
  display: 'block',
  position: 'fixed',
  inset: 'auto 0 0 auto',
  width: '0',
  height: '0',
  margin: '0',
  padding: '0',
  border: '0',
  float: 'none',
  'z-index': '2147483000',
  opacity: '1',
  visibility: 'visible',
  overflow: 'visible',
  transform: 'none',
  filter: 'none',
  'clip-path': 'none',
  contain: 'none',
  'pointer-events': 'auto',
};

function createRoot(): ShadowRoot {
  const host = document.createElement('eshop-chat');
  // Only the host element itself is within reach of page rules such as `* { … !important }`, which
  // also beat `:host` rules. So its box is fixed here, inline and important; `.root` resets the rest.
  for (const [property, value] of Object.entries(HOST_STYLE)) {
    host.style.setProperty(property, value, 'important');
  }
  const root = host.attachShadow({ mode: 'open' });
  // A constructed stylesheet also works on pages whose CSP forbids inline styles.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  root.adoptedStyleSheets = [sheet];
  document.body.append(host);
  return root;
}

/** Reading `sessionStorage` itself throws when the browser blocks site data. */
function tabStorage(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** `<script src="…/widget.js" data-site-key="pk_live_…" async></script>` */
const script = document.currentScript;
if (script instanceof HTMLScriptElement && script.dataset.siteKey) {
  const { siteKey, apiUrl, locale, accent, customerId, customerIssuedAt, customerSignature } =
    script.dataset;
  const issuedAt = Number(customerIssuedAt);
  const start = () =>
    init({
      siteKey,
      apiUrl: apiUrl ?? new URL(script.src).origin,
      ...(locale ? { locale } : {}),
      ...(accent ? { accent } : {}),
      ...(customerId && customerSignature && Number.isInteger(issuedAt)
        ? { customer: { id: customerId, issuedAt, signature: customerSignature } }
        : {}),
    });
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
}
