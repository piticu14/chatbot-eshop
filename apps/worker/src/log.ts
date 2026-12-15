/** Logs error types and codes only: database errors carry shop data and URLs can carry tokens. */
export function logError(context: string, error: unknown): void {
  const codes: string[] = [];
  for (let e = error; e instanceof Error && codes.length < 5; e = e.cause) {
    codes.push('code' in e ? `${e.name}(${String(e.code)})` : e.name);
  }
  console.error(`${context}: ${codes.join(' < ') || 'unknown error'}`);
}
