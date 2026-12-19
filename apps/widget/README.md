# Chat widget (B-04)

One script for any shop page. Preact in a Shadow DOM, so the shop's styles and the widget's cannot mix.

## See it

```bash
pnpm demo     # http://127.0.0.1:5173, stop with Ctrl+C
```

First time only: `cp -n .env.example .env && pnpm --filter api keys`. Answers are fake until B-07. Put
`/chyba` in a question to see a failure and *Try again*, or `/dlouhá` for a long answer to stop.

## Add it to a shop

```html
<script src="https://…/widget.js" data-site-key="pk_live_…" async></script>
```

| Attribute | Meaning |
|---|---|
| `data-site-key` | Required. The shop's public key |
| `data-api-url` | Chat API address. Default: where `widget.js` comes from |
| `data-locale` | `cs` or `en`. Default: the shop's language |
| `data-accent` | Main colour, `#rrggbb`. Text on it stays readable |
| `data-customer-id`, `data-customer-issued-at`, `data-customer-signature` | A customer signed in on the shop, signed on the shop's server (B-10, `docs/integration-guide/`) |

Or from JavaScript, after a script tag without `data-site-key`:

```js
EshopChat.init({ siteKey: 'pk_live_…', apiUrl: 'https://…', locale: 'cs', accent: '#22402f' });
EshopChat.open();
EshopChat.close();
const stop = EshopChat.on('add_to_cart', ({ externalId, quantity, product }) => myCart.add(externalId, quantity));
```

With a signed-in customer: `EshopChat.init({ …, customer: { id, issuedAt, signature } })`. Then the assistant can
show this customer's orders by number alone. If the API refuses the signature, the chat starts without the
sign-in and warns in the console. A saved chat belongs to one sign-in: after a log-out or another log-in it is
dropped. In `pnpm demo`, the links in the shop's header sign you in as one of the two demo customers.

Events: `open`, `close`, `message` (`{ role, text }`), `add_to_cart`. "Add to cart" is shown only while the page
listens to `add_to_cart`. The widget never changes the cart itself.

A shop with a Content Security Policy must allow the script's origin in `script-src`, the API in `connect-src`
and its product pictures in `img-src`. Inline styles are not needed. For the bot check (B-08) it must also allow
`https://challenges.cloudflare.com` in `script-src` and `frame-src`.

The bot check (Cloudflare Turnstile) appears only when the API asks for it, for visitors from an address that
opened many chats or sent many messages. It is the one part rendered in the page's own DOM: an element with
`slot="challenge"` inside `<eshop-chat>`, shown in the panel through a slot, because Cloudflare's script does not
document Shadow DOM support. The rest of the widget stays in its Shadow DOM.

## Rules in the code

- Sizes in px only. `rem` follows the shop page and would break the layout.
- No HTML strings: no `innerHTML` and no `dangerouslySetInnerHTML`. Links only `http(s)` and `mailto`.
- The AI notice, the sensitive-data notice and "Contact a person" cannot be turned off (data-protection §4).
- `widget.js` stays under 50 KB gzip; the build checks it. Import contracts as types only, or Zod gets bundled.

## Tests

`pnpm --filter widget test` (logic) and `pnpm e2e` (browsers in Docker, real API with the fake model).
