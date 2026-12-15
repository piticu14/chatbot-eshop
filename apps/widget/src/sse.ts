/**
 * Reads the AI SDK UI message stream v1 (SSE). Own reader because the AI SDK client alone is about
 * 50 KB gzip, which is the budget for the whole widget.
 */
export type StreamPart = { type: string } & Record<string, unknown>;

export async function* readStream(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamPart> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      // The last piece is incomplete until the next blank line.
      buffer = events.pop() ?? '';
      for (const event of events) {
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (data && data !== '[DONE]') yield JSON.parse(data) as StreamPart;
      }
      if (done) return;
    }
  } finally {
    // Also ends the request when the caller stops reading early.
    reader.cancel().catch(() => {});
  }
}
