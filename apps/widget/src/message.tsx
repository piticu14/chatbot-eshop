import type { ProductCard } from '@eshop-chat/contracts';
import { useMemo, useState } from 'preact/hooks';
import type { Chat } from './chat.ts';
import { DownIcon, UpIcon } from './icons.tsx';
import { type Inline, parseMarkdown } from './markdown.ts';
import { linkProps, safeUrl } from './safe-url.ts';
import type { Texts } from './texts.ts';
import type { AssistantMessage } from './types.ts';

const IMAGE_PROTOCOLS = new Set(['http:', 'https:']);

function InlineContent({ content }: { content: Inline[] }) {
  return (
    <>
      {content.map((node) => {
        if (typeof node === 'string') return node;
        if (node.type === 'link') return <a {...linkProps(node.href)}>{node.text}</a>;
        const Tag = node.type;
        return <Tag>{node.text}</Tag>;
      })}
    </>
  );
}

function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div class="text">
      {blocks.map((block) => {
        if (block.type === 'code') return <pre>{block.text}</pre>;
        if (block.type === 'list') {
          const items = block.items.map((item) => (
            <li>
              <InlineContent content={item} />
            </li>
          ));
          return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>;
        }
        const content = <InlineContent content={block.content} />;
        return <p>{block.type === 'heading' ? <strong>{content}</strong> : content}</p>;
      })}
    </div>
  );
}

function formatPrice({ amount, currency }: ProductCard['price'], locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  }).format(amount);
}

function Product(props: {
  product: ProductCard;
  texts: Texts;
  locale: string;
  onAddToCart: ((product: ProductCard) => void) | undefined;
}) {
  const { product, texts, locale, onAddToCart } = props;
  const [broken, setBroken] = useState(false);
  const image = broken ? undefined : safeUrl(product.imageUrl, IMAGE_PROTOCOLS);
  const canBuy = product.availability === 'in_stock' || product.availability === 'preorder';
  return (
    <li class={image ? 'card' : 'card plain'}>
      {image && (
        <img
          src={image}
          alt=""
          loading="lazy"
          referrerpolicy="no-referrer"
          onError={() => setBroken(true)}
        />
      )}
      <div class="body">
        <a {...linkProps(product.url)}>{product.name}</a>
        <div class="price">
          {formatPrice(product.price, locale)}
          {product.originalPrice && (
            <s>
              <span class="hidden">{texts.originalPrice} </span>
              {formatPrice(product.originalPrice, locale)}
            </s>
          )}
        </div>
        <div class={`stock ${product.availability}`}>
          {texts.availability[product.availability]}
        </div>
        {onAddToCart && canBuy && (
          <button
            type="button"
            class="cart"
            aria-label={`${texts.addToCart}: ${product.name}`}
            onClick={() => onAddToCart(product)}
          >
            {texts.addToCart}
          </button>
        )}
      </div>
    </li>
  );
}

export function Answer(props: {
  message: AssistantMessage;
  isLast: boolean;
  chat: Chat;
  texts: Texts;
  locale: string;
  onAddToCart: ((product: ProductCard) => void) | undefined;
}) {
  const { message, isLast, chat, texts, locale, onAddToCart } = props;
  const rate = (value: 'up' | 'down') =>
    chat.rate(message.id, message.feedback === value ? null : value);
  return (
    <div class="assistant">
      <span class="hidden">{texts.title}: </span>
      {message.text && <Markdown text={message.text} />}
      {message.state === 'streaming' && !message.text && (
        <p class="activity">
          {message.activity && <span>{texts.activity[message.activity]}</span>}
          <span class="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </p>
      )}
      {message.products.length > 0 && (
        <ul class="cards" aria-label={texts.products}>
          {message.products.map((product) => (
            <Product
              key={product.externalId}
              product={product}
              texts={texts}
              locale={locale}
              onAddToCart={onAddToCart}
            />
          ))}
        </ul>
      )}
      {message.sources.length > 0 && (
        <p class="sources">
          {texts.sources}:{' '}
          {message.sources.map((source) => (
            <a key={source.id} {...linkProps(source.url)}>
              {source.title}
            </a>
          ))}
        </p>
      )}
      {message.state === 'stopped' && <p class="status">{texts.stopped}</p>}
      {message.state === 'failed' && (
        <div class="status problem">
          {failureText(message.error, texts)}{' '}
          {isLast && message.error !== 'paused' && (
            <button type="button" class="link" onClick={() => chat.retry()}>
              {texts.retry}
            </button>
          )}
        </div>
      )}
      {message.state === 'done' && message.canRate && (
        <div class="rate">
          <button
            type="button"
            class="icon"
            aria-label={texts.helpful}
            aria-pressed={message.feedback === 'up'}
            onClick={() => rate('up')}
          >
            <UpIcon />
          </button>
          <button
            type="button"
            class="icon"
            aria-label={texts.notHelpful}
            aria-pressed={message.feedback === 'down'}
            onClick={() => rate('down')}
          >
            <DownIcon />
          </button>
        </div>
      )}
    </div>
  );
}

export function failureText(error: AssistantMessage['error'], texts: Texts): string {
  if (error === 'busy') return texts.busy;
  if (error === 'paused') return texts.paused;
  if (error === 'timeout') return texts.timeout;
  return texts.failed;
}
