import { isIPv4, isIPv6 } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';

/** The client's address. Each trusted proxy appends one X-Forwarded-For entry, so count from the right. */
export function clientIp(c: Context, trustedProxyHops: number): string {
  const direct = getConnInfo(c).remote.address ?? 'unknown';
  if (trustedProxyHops === 0) return direct;
  const forwarded = (c.req.header('x-forwarded-for') ?? '').split(',').map((s) => s.trim());
  const address = forwarded.at(-trustedProxyHops) ?? '';
  return isIPv4(address) || isIPv6(address) ? address : direct;
}

/** Groups IPv6 by /64: one customer usually controls the whole block and could rotate inside it. */
export function rateLimitKey(address: string): string {
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mapped) return mapped;
  if (!isIPv6(address)) return address;
  // The URL parser normalises the address (drops zone-free variations and leading zeros).
  const normal = new URL(`http://[${address.split('%')[0]}]`).hostname.slice(1, -1);
  const [head = '', tail] = normal.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array<string>(gap).fill('0'), ...right].slice(0, 4).join(':');
}
