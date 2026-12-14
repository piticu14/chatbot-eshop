import { createHash } from 'node:crypto';
import { FORMAT_VERSION, type ProcessRule, SITE_URL } from './config.ts';

/** One Dify document as we want it to exist. */
export interface SyncDoc {
  /** Stable source ID: product group key or page ID. Stored as document metadata. */
  externalId: string;
  /** Document name in Dify; shown in citations. */
  name: string;
  text: string;
  /** Dify `doc_language`, e.g. "Czech". */
  docLanguage: string;
}

export interface HashedDoc extends SyncDoc {
  /** sha256 over everything that ends up in Dify (name, text, chunking rule, format version). */
  contentHash: string;
}

export function withHash(doc: SyncDoc, rule: ProcessRule): HashedDoc {
  const hash = createHash('sha256')
    .update(JSON.stringify([FORMAT_VERSION, doc.name, doc.text, doc.docLanguage, rule]))
    .digest('hex');
  return { ...doc, contentHash: `sha256:${hash}` };
}

const SITE_ORIGIN = new URL(SITE_URL).origin;

/** Track A is one shop only: refuse anything that is not on the demo shop's origin. */
export function assertShopUrl(url: string, what: string): void {
  if (new URL(url).origin !== SITE_ORIGIN) {
    throw new Error(`${what}: ${url} is not on ${SITE_ORIGIN} (Track A serves one shop only)`);
  }
}

export const DOC_LANGUAGE: Record<string, string> = { cs: 'Czech', en: 'English' };

export function docLanguage(lang: string): string {
  return DOC_LANGUAGE[lang.slice(0, 2)] ?? 'English';
}
