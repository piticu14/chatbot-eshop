import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

/**
 * Downloads an address that a merchant typed in, so it is untrusted (SSRF). Every hop, redirects
 * included, must resolve to public addresses only, and the connection goes to the address that was
 * checked, so a second DNS answer cannot swap it. Size and time are limited.
 */
export const USER_AGENT = 'EshopChatBot/1.0';

export interface FetchRequest {
  headers?: Record<string, string>;
  /**
   * POST sends `body` and never follows a redirect: a signed request must reach only the address that
   * was configured (the 3xx response is returned as it is). Default GET.
   */
  method?: 'GET' | 'POST';
  body?: string;
  /** Limit for the decompressed body. */
  maxBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
}
export interface FetchResponse {
  status: number;
  headers: Record<string, string | undefined>;
  /** The address after redirects. */
  url: string;
  /** Must be read to the end or cancelled with `discard()`. Fails above `maxBytes`. */
  body: AsyncIterable<Uint8Array>;
  discard(): void;
}
export type SafeFetch = (url: string, request: FetchRequest) => Promise<FetchResponse>;

export type FetchErrorCode = 'blocked_address' | 'unreachable' | 'too_large' | 'timeout' | 'http';

/** The message is safe to show: it names the host at most, because URLs can contain tokens. */
export class FetchError extends Error {
  override readonly name = 'FetchError';
  readonly code: FetchErrorCode;
  constructor(code: FetchErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.code = code;
  }
}

const MAX_REDIRECTS = 5;

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv4');
}
/** Public IPv6 is 2000::/3. The exceptions inside it can carry or reach other networks. */
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  return family === 6 && publicV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

export type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;

export function createSafeFetch(
  options: {
    /** `host:port` values that may be private. For the local demo and tests only. */
    allowPrivateHosts?: readonly string[];
    resolve?: Resolve;
  } = {},
): SafeFetch {
  const allowed = new Set(options.allowPrivateHosts);
  const resolve = options.resolve ?? ((host) => lookup(host, { all: true }));

  async function checkedAddress(url: URL) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new FetchError('blocked_address', 'Only http and https addresses are allowed');
    }
    if (url.username || url.password) {
      throw new FetchError('blocked_address', 'Addresses with a user name are not allowed');
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    let addresses: { address: string; family: number }[];
    try {
      addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host);
    } catch (cause) {
      throw new FetchError('unreachable', `${url.hostname} was not found`, { cause });
    }
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    const [first] = addresses;
    if (!first) throw new FetchError('unreachable', `${url.hostname} was not found`);
    const isPublic = addresses.every((a) => isPublicAddress(a.address));
    if (!isPublic && !allowed.has(`${url.hostname}:${port}`)) {
      throw new FetchError('blocked_address', `${url.hostname} is not a public address`);
    }
    return first;
  }

  async function open(url: URL, request: FetchRequest, signal: AbortSignal) {
    const target = await checkedAddress(url);
    signal.throwIfAborted();
    return new Promise<http.IncomingMessage>((done, fail) => {
      const client = url.protocol === 'https:' ? https : http;
      const body = request.method === 'POST' ? Buffer.from(request.body ?? '', 'utf8') : undefined;
      const req = client.request(
        url,
        {
          method: request.method ?? 'GET',
          agent: false,
          signal,
          headers: {
            'user-agent': USER_AGENT,
            'accept-encoding': 'gzip, br, deflate',
            ...(body ? { 'content-length': String(body.length) } : {}),
            ...request.headers,
          },
          // Connects to the checked address. TLS still verifies the host name.
          lookup: (_host, opts, callback) => {
            if (opts.all) callback(null, [target]);
            else callback(null, target.address, target.family);
          },
        },
        done,
      );
      req.on('error', fail);
      req.end(body);
    });
  }

  return async (address, request) => {
    const timeout = AbortSignal.timeout(request.timeoutMs);
    const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout;
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      throw new FetchError('blocked_address', 'Not a valid address');
    }
    const translate = (error: unknown) => {
      if (error instanceof FetchError) return error;
      if (request.signal?.aborted) return request.signal.reason;
      if (timeout.aborted) return new FetchError('timeout', `${url.hostname} took too long`);
      return new FetchError('unreachable', `The connection to ${url.hostname} failed`, {
        cause: error,
      });
    };

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let response: http.IncomingMessage;
      try {
        response = await open(url, request, signal);
      } catch (error) {
        throw translate(error);
      }
      const status = response.statusCode ?? 0;
      const location = response.headers.location;
      if (request.method !== 'POST' && [301, 302, 303, 307, 308].includes(status) && location) {
        response.destroy();
        try {
          url = new URL(location, url);
        } catch {
          throw new FetchError('unreachable', `${url.hostname} redirects to an invalid address`);
        }
        continue;
      }
      return {
        status,
        headers: Object.fromEntries(
          Object.entries(response.headers).map(([k, v]) => [
            k,
            Array.isArray(v) ? v.join(', ') : v,
          ]),
        ),
        url: url.href,
        body: readBody(response, request.maxBytes, url.hostname, translate),
        discard: () => void response.destroy(),
      };
    }
    throw new FetchError('unreachable', `${url.hostname} redirects too many times`);
  };
}

async function* readBody(
  response: http.IncomingMessage,
  maxBytes: number,
  host: string,
  translate: (error: unknown) => unknown,
): AsyncGenerator<Uint8Array> {
  const encoding = response.headers['content-encoding']?.trim().toLowerCase();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip()
      : encoding === 'br'
        ? createBrotliDecompress()
        : encoding === 'deflate'
          ? createInflate()
          : undefined;
  let stream: Readable = response;
  if (decoder) {
    response.on('error', (error) => decoder.destroy(error));
    // A connection cut short emits `close` without an end; the decoder must not wait forever.
    response.on('close', () => {
      if (!response.readableEnded) decoder.destroy(new Error('The connection closed early'));
    });
    stream = response.pipe(decoder);
  }
  let total = 0;
  try {
    for await (const chunk of stream) {
      total += chunk.length;
      // Counted after decompression, so a small "zip bomb" is stopped too.
      if (total > maxBytes) {
        throw new FetchError('too_large', `The file from ${host} is larger than allowed`);
      }
      yield chunk;
    }
  } catch (error) {
    throw translate(error);
  } finally {
    response.destroy();
  }
}

export async function readAll(response: FetchResponse): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** Turns an HTTP error status into a failure. Discards the body. */
export function assertOk(response: FetchResponse): void {
  if (response.status >= 200 && response.status < 300) return;
  response.discard();
  const host = new URL(response.url).hostname;
  throw new FetchError('http', `${host} answered with HTTP ${response.status}`);
}
