/**
 * Matches a path against a pattern where `*` stands for any text: `/info/*`. No regular expressions:
 * merchants write these, and a badly built expression can hang the worker.
 */
export function matchesPattern(path: string, pattern: string): boolean {
  const [first = '', ...rest] = pattern.split('*');
  if (rest.length === 0) return path === pattern;
  if (!path.startsWith(first)) return false;
  let from = first.length;
  const last = rest.pop() ?? '';
  for (const part of rest) {
    const at = path.indexOf(part, from);
    if (at === -1) return false;
    from = at + part.length;
  }
  return path.length - last.length >= from && path.endsWith(last);
}
