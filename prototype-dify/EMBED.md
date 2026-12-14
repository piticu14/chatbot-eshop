# Track A embed on the demo shop (A-05)

The Chatflow (`CHATFLOW.md`) as Dify's chat bubble on the demo shop's pages. Track A only: one shop.

```bash
pnpm --filter prototype-dify demo-shop     # http://127.0.0.1:4000 (loopback only)
```

`.env` needs `DIFY_EMBED_TOKEN`: Dify console → the app → *Publish* → *Embed into site* → the `token`
value. It is public by design (it is in every page), so anyone who can reach Dify can spend Claude
credit with it: see *Risks*.

## How it works

- The pages are the fixture site `evals/fixtures/demo-shop/site/`, served with clean URLs (`/doprava`,
  `/en/shipping`). The server adds the embed snippet before `</body>` **while serving**, so the
  evaluation fixtures stay untouched. Only those pages, `robots.txt` and `sitemap.xml` are served.
- The snippet is the one Dify 1.21.0 generates (`web/app/components/app/overview/app-card-utils.ts`):
  `window.difyChatbotConfig` with `token` and `baseUrl`, then `embed.min.js` from Dify, plus the bubble
  colour. `embed.min.js` adds a button and an iframe with `<baseUrl>/chatbot/<token>`; Dify allows
  framing for published app routes only (`web/proxy.ts`).
- **No `inputs`:** the Chatflow has no Start variables; the answer language follows each message.
- **Dify URL per request:** pages opened through the tailnet (`*.ts.net` in `Host` or
  `X-Forwarded-Host`) load Dify from `https://<same name>:8443`; otherwise from `DIFY_WEB_URL`
  (default `http://127.0.0.1:8080`). Same host name means the iframe is *same-site*, so Safari's
  tracking prevention does not block its storage.
- The product links in answers point to the fictional `https://demo-shop.example/p/…` (that is what the
  feed contains), so they do not open; the check is that they render as links.
- CLAUDE.md's widget rules (Shadow DOM, no `rem`) are for our own widget (B-04). Dify's bubble is its
  own iframe and uses `rem`; that is Dify's code, not ours.

## Desktop (Windows browser)

WSL forwards `127.0.0.1:4000` to Windows, and Docker Desktop publishes Dify on Windows `localhost:8080`.
Open <http://localhost:4000/>.

**Mobile emulation:** Chrome or Edge DevTools (F12) → *Toggle device toolbar* (Ctrl+Shift+M) → *iPhone 14
Pro Max* and *iPhone SE* → reload.

## iPhone over Tailscale (private tailnet, no public exposure)

One-time setup (owner):

1. Install Tailscale on Windows and on the iPhone (App Store); sign in to the **same** account on both.
2. Admin console (<https://login.tailscale.com/admin/dns>): **MagicDNS** on, **HTTPS Certificates** on.
3. PowerShell on Windows (not WSL):

   ```powershell
   tailscale serve --bg --https=443 localhost:4000    # demo shop
   tailscale serve --bg --https=8443 localhost:8080   # Dify (chat page + API)
   tailscale serve status                             # shows https://<machine>.<tailnet>.ts.net
   ```

   **Never `tailscale funnel`**: that would publish the page, the Dify console and the token to the internet.
4. On the iPhone, with Tailscale connected: open `https://<machine>.<tailnet>.ts.net/` in Safari.

Switch off after the test (or after A-06): `tailscale serve reset`.

What the tailnet exposes: the demo pages and the whole Dify web (including the console login page) to
the owner's own signed-in devices only.

## Checklist (each on desktop, emulated phone and iPhone)

1. The bubble appears bottom right on `/`, `/doprava` and `/en/shipping`; it does not cover page content
   that cannot be scrolled past.
2. Tap: the chat window opens with the opening statement and the three suggested questions.
3. *"Hledám nepromokavé boty na túry vel. 44"* → answer with products, prices and links rendered as
   links; sources (citations) shown under the answer.
4. Follow-up *"A do 3000 Kč?"* → answer refers to the same boots (rewrite step works in the widget).
5. *"What does shipping to Slovakia cost?"* → English answer.
6. Close and reopen the bubble: the conversation is still there. Reload the page: note whether it is kept.
7. Phone only: the window fits the screen; the keyboard does not hide the input field; the page behind
   does not scroll while typing; rotating to landscape keeps it usable.

## Results

2026-12-14, Dify 1.21.0, Chatflow `Horská výbava Demo – asistent (haiku)`:

| Where | How | Result (owner) |
|---|---|---|
| Desktop | Windows browser, <http://localhost:4000/> | bubble works, chat answers |
| Phone, emulated | DevTools device mode | see *Open* below |
| Phone, real | iPhone, Safari over Tailscale (`https://<machine>.<tailnet>.ts.net/`, Dify on `:8443`) | bubble works, chat answers |

The demo-shop server log shows the page requests from both `localhost` and the tailnet host name, so the
iPhone test went through the Tailscale path and the `:8443` Dify switch. The owner reported "works"; the
seven checklist points were not reported one by one.

**Open:** no separate result for DevTools emulation (the real iPhone test covers it), and no notes on
checklist point 7 (keyboard, rotation). A-06 adds any layout problems it finds to the report.

## Risks (for the A-06 report)

- **Public token:** the token is in the page; anyone who can reach Dify can call the Chatflow without
  limit. Here only loopback and the owner's tailnet reach it, and the Anthropic workspace is capped at
  $10/month (`MODELS.md`); Voyage has only an alert. A public deployment of Dify would need a gateway
  with rate limits, which Dify's embed does not offer.
- **Dify outside our control:** look and behaviour of the bubble and the chat page are Dify's; the
  bubble uses `rem` units and no Shadow DOM, which our own widget must not (CLAUDE.md).
