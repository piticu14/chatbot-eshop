const ALLOWED = new Set(['http:', 'https:', 'mailto:']);

/** Returns a link that is safe to render, or undefined. Blocks `javascript:`, `data:` and relative URLs. */
export function safeUrl(value: unknown, protocols = ALLOWED): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return protocols.has(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Shop pages open in place, because the chat follows the shopper; other sites get a new tab. */
export function linkProps(href: string) {
  const sameSite = new URL(href).origin === location.origin;
  return { href, rel: 'noopener noreferrer nofollow', ...(sameSite ? {} : { target: '_blank' }) };
}
