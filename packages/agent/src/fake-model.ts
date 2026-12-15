import { setTimeout as sleep } from 'node:timers/promises';
import type { AnswerModel } from './answer.ts';

const TEXT = 'Toto je zkušební odpověď. Například tyto nepromokavé běžecké boty:';

/** Streams a fixed answer with one product card and one source. Free and offline (B-03, B-04). */
export function createFakeModel(options: { delayMs: number }): AnswerModel {
  return {
    name: 'fake',
    async *stream({ signal }) {
      for (const word of TEXT.match(/\S+\s*/g) ?? []) {
        await sleep(options.delayMs, undefined, { signal });
        yield { type: 'text', text: word };
      }
      yield {
        type: 'products',
        products: [
          {
            externalId: 'RB-TRX-BLK',
            name: 'TrailCo Trail X WP běžecké boty pánské, černá',
            url: 'https://demo-shop.example/p/trailco-trail-x-wp-bezecke-boty-cerna',
            price: { amount: 2290, currency: 'CZK', vatIncluded: true },
            availability: 'in_stock',
          },
        ],
      };
      yield {
        type: 'source',
        source: {
          id: 'shipping',
          url: 'https://demo-shop.example/doprava',
          title: 'Doprava a dodání',
        },
      };
    },
  };
}
