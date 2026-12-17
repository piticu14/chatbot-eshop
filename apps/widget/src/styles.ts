/** Pixels only: `rem` follows the shop page's root font size, which the shadow root cannot stop. */
export const CSS = `
* { box-sizing: border-box; }
/* Stops everything the page would pass down by inheritance. */
.root {
  all: initial; display: block; direction: ltr;
  --accent: #1d4ed8; --on-accent: #fff; --link: #1d4ed8; --text: #1a1d23; --muted: #596070; --line: #dfe2e8; --soft: #f3f5f8;
  font: 400 15px/1.5 -apple-system, "Segoe UI", Roboto, "Noto Sans", "Liberation Sans", system-ui, sans-serif; color: var(--text); text-align: left;
}
button, textarea { font: inherit; color: inherit; margin: 0; }
button { cursor: pointer; border: 0; background: none; padding: 0; }
button:disabled { cursor: default; opacity: .45; }
a { color: var(--link); text-decoration: underline; text-underline-offset: 2px; overflow-wrap: anywhere; }
:focus-visible { outline: 3px solid var(--link); outline-offset: 2px; }
svg { display: block; width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.launcher {
  position: fixed; right: 20px; bottom: 20px; width: 60px; height: 60px; border-radius: 50%; display: grid; place-items: center;
  background: var(--accent); color: var(--on-accent); box-shadow: 0 6px 20px rgb(15 23 42 / .28); transition: transform .15s;
}
.launcher:hover { transform: scale(1.06); }
.launcher svg { width: 28px; height: 28px; }
.launcher:focus-visible { outline-color: var(--text); }
.panel {
  position: fixed; right: 20px; bottom: 20px; width: 390px; height: min(640px, calc(100vh - 40px)); height: min(640px, calc(100dvh - 40px));
  display: flex; flex-direction: column; overflow: hidden; background: #fff; border-radius: 16px;
  box-shadow: 0 12px 48px rgb(15 23 42 / .3); animation: rise .18s ease-out;
}
@keyframes rise { from { opacity: 0; transform: translateY(12px); } }
.header { display: flex; align-items: center; gap: 4px; padding: 12px 10px 12px 16px; background: var(--accent); color: var(--on-accent); }
.header h2 { flex: 1; min-width: 0; margin: 0; font-size: 16px; line-height: 1.3; font-weight: 650; }
.header h2 span { display: block; font-size: 13px; font-weight: 400; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.icon { width: 40px; height: 40px; border-radius: 8px; display: grid; place-items: center; flex: none; }
.header .icon:hover { background: rgb(255 255 255 / .18); }
.header .icon:focus-visible { outline-color: var(--on-accent); outline-offset: -3px; }
.log { flex: 1; overflow-y: auto; overscroll-behavior: contain; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.log:focus-visible { outline-offset: -3px; }
.intro { color: var(--muted); font-size: 14px; }
.intro p { margin: 0 0 6px; }
.intro p:first-child { color: var(--text); font-size: 15px; }
.user { align-self: flex-end; max-width: 85%; padding: 9px 13px; border-radius: 14px 14px 4px 14px; background: var(--accent); color: var(--on-accent); white-space: pre-wrap; overflow-wrap: anywhere; }
.assistant { align-self: stretch; }
.note { align-self: center; text-align: center; color: var(--muted); font-size: 13px; border-top: 1px solid var(--line); padding-top: 8px; width: 100%; }
.text { overflow-wrap: anywhere; }
.text p, .text ul, .text ol, .text pre { margin: 0 0 8px; }
.text p { white-space: pre-line; }
.text ul, .text ol { padding-left: 22px; }
.text code, .text pre { font: 13px/1.5 ui-monospace, Menlo, Consolas, monospace; background: var(--soft); border-radius: 4px; padding: 1px 4px; }
.text pre { padding: 10px; overflow-x: auto; }
.dots { display: inline-flex; gap: 4px; padding: 8px 0; }
.dots i { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); animation: blink 1.2s infinite; }
.dots i:nth-child(2) { animation-delay: .2s; } .dots i:nth-child(3) { animation-delay: .4s; }
@keyframes blink { 0%, 60%, 100% { opacity: .25; } 30% { opacity: 1; } }
.cards { list-style: none; margin: 4px 0 8px; padding: 0; display: grid; gap: 8px; }
.card { display: grid; grid-template-columns: auto 1fr; gap: 12px; padding: 10px; border: 1px solid var(--line); border-radius: 12px; }
.card img { width: 72px; height: 72px; object-fit: contain; border-radius: 8px; background: var(--soft); }
.card .body { grid-column: 2; min-width: 0; }
.card.plain .body { grid-column: 1 / -1; }
.card a { font-weight: 600; color: var(--text); text-decoration: none; line-height: 1.35; display: block; }
.card a:hover { text-decoration: underline; }
.price { margin-top: 4px; font-weight: 650; }
.price s { color: var(--muted); font-weight: 400; font-size: 13px; margin-left: 6px; }
.stock { font-size: 13px; color: var(--muted); } .stock.in_stock { color: #146c38; }
.cart { margin-top: 8px; padding: 7px 14px; min-height: 36px; border-radius: 8px; background: var(--accent); color: var(--on-accent); font-weight: 600; font-size: 14px; }
.sources { font-size: 13px; color: var(--muted); margin: 0 0 4px; }
.sources a + a::before { content: "· "; display: inline-block; white-space: pre; color: var(--muted); }
.rate { display: flex; gap: 2px; margin-left: -8px; color: var(--muted); }
.rate .icon { width: 34px; height: 34px; } .rate .icon:hover { background: var(--soft); }
.rate svg { width: 17px; height: 17px; }
.rate [aria-pressed=true] { color: var(--link); } .rate [aria-pressed=true] svg { fill: currentColor; fill-opacity: .2; }
.status { font-size: 14px; color: var(--muted); }
.activity { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 14px; color: var(--muted); }
.challenge { display: flex; flex-direction: column; gap: 8px; }
.status.problem { color: #a31621; }
.link { color: var(--link); text-decoration: underline; text-underline-offset: 2px; font-weight: 600; min-height: 28px; }
.contact { border-top: 1px solid var(--line); padding: 10px 16px; font-size: 14px; background: var(--soft); }
.contact p { margin: 0 0 2px; } .contact small { font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.composer { display: flex; align-items: flex-end; gap: 8px; padding: 10px 12px; border-top: 1px solid var(--line); }
/* 16px stops iOS from zooming the page when the field gets focus. */
.composer textarea { flex: 1; min-width: 0; resize: none; font-size: 16px; line-height: 1.4; padding: 9px 12px; height: 42px; max-height: 120px; border: 1px solid #858c9b; border-radius: 10px; background: #fff; }
.composer textarea::placeholder { color: var(--muted); opacity: 1; }
.composer button { width: 42px; height: 42px; border-radius: 10px; display: grid; place-items: center; background: var(--accent); color: var(--on-accent); flex: none; }
.footer { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 0 14px 10px; font-size: 13px; color: var(--muted); }
@media (max-width: 480px) {
  .panel { inset: 0; width: 100%; height: 100%; height: 100dvh; border-radius: 0; }
  .footer { padding-bottom: max(10px, env(safe-area-inset-bottom)); }
}
@media (prefers-reduced-motion: reduce) { *, .panel { animation: none !important; transition: none !important; } }
@media print { .root { display: none; } }
`;
