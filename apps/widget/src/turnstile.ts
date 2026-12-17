/**
 * Cloudflare Turnstile in the widget (B-08). Loaded only when the API asks for a challenge, so most
 * shoppers never load it. Explicit rendering, as documented on 2026-12-17:
 * https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/
 *
 * The documented `render()` takes a selector, and Cloudflare documents nothing about shadow roots,
 * so the challenge goes into an element in the page's own DOM: a child of the widget's host element
 * with `slot="challenge"`, which the shadow tree shows in the chat panel. The rest of the widget
 * stays in its Shadow DOM. Shops with a CSP must allow `https://challenges.cloudflare.com` in
 * `script-src` and `frame-src`.
 */
const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render(
    container: string,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      'error-callback': () => void;
      'expired-callback': () => void;
      size: 'flexible';
    },
  ): string | undefined;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | undefined;

function loadTurnstile(): Promise<TurnstileApi> {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    if (window.turnstile) {
      resolve(window.turnstile);
      return;
    }
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile missing'));
    script.onerror = () => reject(new Error('Turnstile could not be loaded'));
    document.head.append(script);
  }).catch((error: unknown) => {
    // Let a later attempt load it again (for example after the network came back).
    loading = undefined;
    throw error;
  });
  return loading;
}

/** Returns the `solveChallenge` function for `Chat`: shows the check, resolves with its token. */
export function createChallengeSolver(host: HTMLElement): (siteKey: string) => Promise<string> {
  return async (siteKey) => {
    const turnstile = await loadTurnstile();
    const container = document.createElement('div');
    container.id = `eshop-chat-challenge-${Math.random().toString(36).slice(2)}`;
    container.slot = 'challenge';
    host.append(container);
    let widgetId: string | undefined;
    try {
      return await new Promise<string>((resolve, reject) => {
        widgetId = turnstile.render(`#${container.id}`, {
          sitekey: siteKey,
          callback: resolve,
          'error-callback': () => reject(new Error('Challenge failed')),
          'expired-callback': () => reject(new Error('Challenge expired')),
          size: 'flexible',
        });
      });
    } finally {
      if (widgetId) turnstile.remove(widgetId);
      container.remove();
    }
  };
}
