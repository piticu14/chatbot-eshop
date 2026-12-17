import { setTimeout as sleep } from 'node:timers/promises';
import type { AnswerModel } from './answer.ts';

const ANSWER = `Toto je **zkušební odpověď**, skutečné odpovědi přijdou později. Na mokrý terén se hodí:

- nepromokavá membrána *AquaShield*
- hrubý vzorek podrážky

Například tyto boty:`;

const LONG_ANSWER = Array.from(
  { length: 40 },
  (_, i) => `Toto je věta číslo ${i + 1} v dlouhé zkušební odpovědi.`,
).join(' ');

/**
 * Streams a fixed answer with one product card and one source. Free and offline (B-03, B-04).
 * Questions that contain `/chyba` fail and `/dlouhá` answers slowly, to try retry and stop.
 */
export function createFakeModel(options: { delayMs: number; shopUrl?: string }): AnswerModel {
  const shopUrl = options.shopUrl ?? 'https://demo-shop.example';
  return {
    name: 'fake',
    async *stream({ turns, signal }) {
      const question = turns.at(-1)?.text ?? '';
      const long = question.includes('/dlouhá');
      // Like the real model's tool call, so the demo shows the status line (B-08).
      yield { type: 'status', activity: 'searching_products' };
      await sleep(options.delayMs * 10, undefined, { signal });
      for (const word of (long ? LONG_ANSWER : ANSWER).match(/\S+\s*/g) ?? []) {
        await sleep(options.delayMs, undefined, { signal });
        yield { type: 'text', text: word };
        if (question.includes('/chyba')) throw new Error('Simulated model failure');
      }
      if (long) return;
      yield {
        type: 'products',
        products: [
          {
            externalId: 'RB-TRX-BLK',
            name: 'TrailCo Trail X WP běžecké boty pánské, černá',
            url: new URL('/p/trailco-trail-x-wp-bezecke-boty-cerna', shopUrl).href,
            imageUrl: new URL('/img/rb-trx-blk.jpg', shopUrl).href,
            price: { amount: 2290, currency: 'CZK', vatIncluded: true },
            originalPrice: { amount: 2790, currency: 'CZK', vatIncluded: true },
            availability: 'in_stock',
          },
        ],
      };
      yield {
        type: 'source',
        source: {
          id: 'shipping',
          url: new URL('/doprava', shopUrl).href,
          title: 'Doprava a dodání',
        },
      };
    },
  };
}
