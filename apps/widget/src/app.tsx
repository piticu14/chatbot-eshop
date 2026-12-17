import type { ProductCard } from '@eshop-chat/contracts';
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'preact/hooks';
import type { Accent } from './accent.ts';
import { type Chat, MAX_LENGTH } from './chat.ts';
import type { Emitter } from './emitter.ts';
import { ChatIcon, CloseIcon, NewIcon, SendIcon, StopIcon } from './icons.tsx';
import { Answer, failureText } from './message.tsx';
import { linkProps, safeUrl } from './safe-url.ts';
import { type Texts, textsFor } from './texts.ts';

export interface AppProps {
  chat: Chat;
  emitter: Emitter;
  /** Set by the shop's page; otherwise the shop's default language is used. */
  locale: string | undefined;
  accent: Accent | undefined;
}

export function App({ chat, emitter, locale: fixedLocale, accent }: AppProps) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const stops = [
      chat.subscribe(() => rerender(undefined)),
      emitter.subscribe(() => rerender(undefined)),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [chat, emitter]);

  const { open, session } = chat.state;
  const locale = fixedLocale ?? session?.site.locale ?? (document.documentElement.lang || 'cs');
  const texts = textsFor(locale);
  const launcher = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    // Give the focus back where the shopper left the page, but do not take it on page load.
    if (wasOpen.current && !open) launcher.current?.focus();
    wasOpen.current = open;
  }, [open]);

  return (
    <div
      class="root"
      lang={texts === textsFor('cs') ? 'cs' : 'en'}
      style={
        accent
          ? { '--accent': accent.color, '--on-accent': accent.text, '--link': accent.link }
          : {}
      }
    >
      {open ? (
        <Panel chat={chat} emitter={emitter} texts={texts} locale={locale} />
      ) : (
        <button
          ref={launcher}
          type="button"
          class="launcher"
          aria-label={texts.openChat}
          aria-haspopup="dialog"
          onClick={() => chat.open()}
        >
          <ChatIcon />
        </button>
      )}
    </div>
  );
}

function Panel(props: { chat: Chat; emitter: Emitter; texts: Texts; locale: string }) {
  const { chat, emitter, texts, locale } = props;
  const { messages, session, connection } = chat.state;
  const [showContact, setShowContact] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);

  useEffect(() => {
    void chat.connect();
    input.current?.focus({ preventScroll: true });
  }, [chat]);
  // Follow the answer, unless the shopper scrolled up to read.
  useLayoutEffect(() => {
    if (atBottom.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  });

  const onAddToCart = emitter.has('add_to_cart')
    ? (product: ProductCard) =>
        emitter.emit('add_to_cart', { externalId: product.externalId, quantity: 1, product })
    : undefined;
  const last = messages.at(-1);
  // Screen readers hear one line when an answer starts and the whole answer when it ends.
  let announcement = '';
  if (last?.role === 'assistant') {
    if (last.state === 'streaming') announcement = texts.thinking;
    else if (last.state === 'stopped') announcement = texts.stopped;
    else if (last.state === 'failed') announcement = failureText(last.error, texts);
    else announcement = last.text.replace(/[*`#]/g, '');
  }

  return (
    <section
      class="panel"
      role="dialog"
      aria-labelledby="title"
      onClick={(event) => {
        // On a phone the chat covers the whole page, so it steps aside for the page just opened.
        const link = event.target instanceof Element && event.target.closest('a');
        const opensHere = link && !link.target && link.protocol.startsWith('http');
        if (opensHere && matchMedia('(max-width: 480px)').matches) chat.close();
      }}
      onKeyDown={(event) => {
        // The shop's own shortcuts must not react to typing in the chat.
        event.stopPropagation();
        if (event.key === 'Escape') chat.close();
      }}
    >
      <div class="header">
        <h2 id="title">
          {texts.title}
          {session && <span>{session.site.shopName}</span>}
        </h2>
        <button
          type="button"
          class="icon"
          aria-label={texts.newConversation}
          title={texts.newConversation}
          disabled={messages.length === 0}
          onClick={() => {
            chat.newConversation();
            input.current?.focus();
          }}
        >
          <NewIcon />
        </button>
        <button
          type="button"
          class="icon"
          aria-label={texts.closeChat}
          onClick={() => chat.close()}
        >
          <CloseIcon />
        </button>
      </div>
      <div
        ref={log}
        class="log"
        role="log"
        aria-live="off"
        aria-labelledby="title"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable area must be reachable by keyboard
        tabIndex={0}
        onScroll={({ currentTarget: el }) => {
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {session && (
          <div class="intro">
            <p>{texts.intro(session.site.shopName)}</p>
            <p>
              {texts.notice}{' '}
              {safeUrl(session.site.privacyUrl) && (
                <a {...linkProps(session.site.privacyUrl as string)}>{texts.privacy}</a>
              )}
            </p>
          </div>
        )}
        {messages.map((message) => {
          if (message.role === 'note') {
            return (
              <div key={message.id} class="note">
                {texts.expired}
              </div>
            );
          }
          if (message.role === 'user') {
            return (
              <div key={message.id} class="user">
                <span class="hidden">{texts.you}: </span>
                {message.text}
              </div>
            );
          }
          return (
            <Answer
              key={message.id}
              message={message}
              isLast={message === last}
              chat={chat}
              texts={texts}
              locale={locale}
              onAddToCart={onAddToCart}
            />
          );
        })}
        {connection === 'connecting' && <p class="status">{texts.connecting}</p>}
        {connection === 'challenge' && (
          <div class="challenge">
            <p class="status">{texts.challenge}</p>
            {/* The bot check lives in the page's DOM (Cloudflare's script cannot see into the
                shadow root) and is shown here through this slot. */}
            <slot name="challenge" />
          </div>
        )}
        {connection === 'unavailable' && <p class="status problem">{texts.unavailable}</p>}
        {connection === 'error' && last?.role !== 'assistant' && (
          <div class="status problem">
            {texts.connectionFailed}{' '}
            <button type="button" class="link" onClick={() => chat.connect()}>
              {texts.retry}
            </button>
          </div>
        )}
      </div>
      <div class="hidden" role="status">
        {announcement}
      </div>

      {showContact && <Contact chat={chat} texts={texts} />}
      <Composer chat={chat} texts={texts} input={input} onSend={() => (atBottom.current = true)} />
      <div class="footer">
        <button
          type="button"
          class="link"
          aria-expanded={showContact}
          onClick={() => setShowContact(!showContact)}
        >
          {texts.contact}
        </button>
      </div>
    </section>
  );
}

function Contact({ chat, texts }: { chat: Chat; texts: Texts }) {
  const { session, conversationId } = chat.state;
  const { email, phone, openingHours } = session?.site.handover ?? {};
  return (
    <div class="contact">
      {email && (
        <p>
          <a href={`mailto:${encodeURIComponent(email)}`}>{email}</a>
        </p>
      )}
      {phone && (
        <p>
          <a href={`tel:${phone.replace(/[^\d+]/g, '')}`}>{phone}</a>
        </p>
      )}
      {openingHours && <p>{openingHours}</p>}
      {!email && !phone && <p>{texts.noContact}</p>}
      {conversationId && (
        <small>
          {texts.conversationId}: {conversationId}
        </small>
      )}
    </div>
  );
}

function Composer(props: {
  chat: Chat;
  texts: Texts;
  input: { current: HTMLTextAreaElement | null };
  onSend: () => void;
}) {
  const { chat, texts, input, onSend } = props;
  const [draft, setDraft] = useState('');
  const disabled = chat.state.connection === 'unavailable';

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = '42px';
    if (draft) el.style.height = `${Math.min(el.scrollHeight + 2, 120)}px`;
  }, [draft, input]);

  const submit = () => {
    if (chat.busy || !draft.trim()) return;
    onSend();
    void chat.send(draft);
    setDraft('');
  };

  return (
    <form
      class="composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <textarea
        ref={input}
        rows={1}
        value={draft}
        maxLength={MAX_LENGTH}
        disabled={disabled}
        placeholder={texts.placeholder}
        aria-label={texts.inputLabel}
        onInput={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          // isComposing: Enter confirms a suggestion in some keyboards; it must not send.
          if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
          event.preventDefault();
          submit();
        }}
      />
      {chat.busy ? (
        <button key="stop" type="button" aria-label={texts.stop} onClick={() => chat.stop()}>
          <StopIcon />
        </button>
      ) : (
        <button
          key="send"
          type="submit"
          aria-label={texts.send}
          disabled={disabled || !draft.trim()}
        >
          <SendIcon />
        </button>
      )}
    </form>
  );
}
