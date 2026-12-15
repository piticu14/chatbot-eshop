import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

/** Guide B-04: the script every shopper downloads stays under 50 KB gzip. */
const LIMIT = 50_000;
const size = gzipSync(readFileSync(new URL('../dist/widget.js', import.meta.url))).length;
console.log(`widget.js: ${(size / 1000).toFixed(1)} KB gzip (limit ${LIMIT / 1000} KB)`);
if (size >= LIMIT) process.exit(1);
