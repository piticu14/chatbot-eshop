# Observability (B-11)

JSON logs with request IDs, and OpenTelemetry traces exported to Langfuse. Decisions: ADR 0012.

```ts
import { log, logError, withLogContext, inObservation, setBodies } from '@eshop-chat/observability';

log.info('sync finished', { sourceId, added: 3 }); // one JSON line, every string redacted
logError('Answer not stored', error);               // error type and code only, never the message

await inObservation('search', 'retriever', async (span) => {
  setBodies(span, { input: { query } }); // only in sampled traces, redacted
  return search(query);
});
```

- `src/log.ts`: the logger, `withLogContext()` / `addLogContext()` (request ID, tenant, job ID).
- `src/tracing.ts`: span helpers with Langfuse's attribute names. No-ops until a tracer provider runs.
- `src/setup.ts` (`/setup`): `startTracing()` and the Langfuse span processor; entry points only.
- `src/testing.ts` (`/testing`): `captureSpans()` and `captureLogs()` for tests.

Rules: never log or trace a visitor ID, a customer ID, prompts or tool results; bodies only through
`setBodies()`; numbers and codes through `setMetadata()`.
