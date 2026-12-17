/**
 * The one redaction function for logs and stored tool arguments (data-protection.md §6.3, B-08):
 * e-mail addresses, IP addresses, phone numbers and order-like numbers are replaced before anything
 * is written. Plain string code, so it also works in the browser bundle if ever needed.
 *
 * It errs on the side of removing: product codes with five or more digits become `[number]` too.
 */
const EMAIL = /[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+\.[a-z]{2,}/gi;
const IPV4 = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g;
/**
 * Candidates only; `isIpv6` decides, so times such as 12:30:45 stay. An IPv4 tail is part of it
 * (`::ffff:192.0.2.1`), so IPv6 goes first.
 */
const IPV6_CANDIDATE =
  /(?:[0-9a-f]{0,4}:){2,6}(?:\d{1,3}\.){3}\d{1,3}|[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){1,7}(?:%\w+)?/gi;
/**
 * International numbers, and local ones written in groups (777 123 456). A bare run of digits is
 * treated as an order number below.
 */
const PHONE = /(?:\+|00)\d[\d\s().-]{6,}\d|\b\d{3}[\s.-]\d{3}[\s.-]\d{3,4}\b/g;
/** Order numbers: five or more digits, optionally after a short prefix (OBJ-2024001, #12345). */
const ORDER = /(?:\b[a-z]{1,5}[-/#]?|#)?\d{5,}\b/gi;

export function redact(text: string): string {
  return text
    .replace(EMAIL, '[email]')
    .replace(IPV6_CANDIDATE, (m) => (isIpv6(m) ? '[ip]' : m))
    .replace(IPV4, '[ip]')
    .replace(PHONE, '[phone]')
    .replace(ORDER, '[number]');
}

function isIpv6(candidate: string): boolean {
  // A time or a ratio (12:30:45) has neither a "::" nor a hex letter.
  if (!/::|[a-f]/i.test(candidate)) return false;
  const address = candidate.split('%')[0] ?? '';
  if ((address.match(/::/g) ?? []).length > 1) return false;
  const parts = address.split(':');
  const tail = parts.at(-1) ?? '';
  const ipv4Tail = tail.includes('.');
  if (ipv4Tail && !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(tail)) return false;
  const groups = ipv4Tail ? parts.slice(0, -1) : parts;
  const size = groups.filter(Boolean).length + (ipv4Tail ? 2 : 0);
  const compressed = address.includes('::');
  if (!groups.every((g) => /^[0-9a-f]{0,4}$/i.test(g))) return false;
  return compressed ? size < 8 : size === 8;
}

/** Redacts every string value (top level) and caps its length. Non-objects become `{}`. */
export function redactValues(input: unknown, maxLength = 300): Record<string, unknown> {
  if (typeof input !== 'object' || input === null) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    out[key] = typeof value === 'string' ? redact(value).slice(0, maxLength) : value;
  }
  return out;
}
