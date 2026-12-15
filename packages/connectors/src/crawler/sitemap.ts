import { gunzipSync } from 'node:zlib';
import sax from 'sax';

const MAX_SITEMAP_BYTES = 50_000_000;

/** Reads `<loc>` values from a sitemap or a sitemap index. Accepts `.xml.gz` files too. */
export function parseSitemap(bytes: Uint8Array): { pages: string[]; sitemaps: string[] } {
  const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const data = gzipped ? gunzipSync(bytes, { maxOutputLength: MAX_SITEMAP_BYTES }) : bytes;
  const result = { pages: [] as string[], sitemaps: [] as string[] };
  const path: string[] = [];
  let text = '';
  const parser = sax.parser(true, { trim: true });
  parser.onerror = (error) => {
    throw error;
  };
  parser.onopentag = ({ name }) => {
    path.push(name.slice(name.indexOf(':') + 1));
    text = '';
  };
  parser.ontext = (t) => {
    text += t;
  };
  parser.oncdata = parser.ontext;
  parser.onclosetag = () => {
    const at = path.join('/');
    if (at === 'urlset/url/loc') result.pages.push(text.trim());
    if (at === 'sitemapindex/sitemap/loc') result.sitemaps.push(text.trim());
    path.pop();
  };
  let root = '';
  const open = parser.onopentag;
  parser.onopentag = (tag) => {
    root ||= tag.name.slice(tag.name.indexOf(':') + 1);
    open(tag);
  };
  parser.write(new TextDecoder().decode(data)).close();
  if (root !== 'urlset' && root !== 'sitemapindex') throw new Error('Not a sitemap');
  return result;
}
