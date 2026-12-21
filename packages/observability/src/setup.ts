import { LangfuseSpanProcessor } from '@langfuse/otel';
import type { Context } from '@opentelemetry/api';
import type {
  ReadableSpan,
  Span,
  SpanExporter,
  SpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { redactDeep } from './log.ts';
import { ATTR, TRACER_NAME, traceScopeOf } from './tracing.ts';

/**
 * Starts tracing for a process (api). Imported only by entry points: the libraries use
 * `@opentelemetry/api` through `tracing.ts`, which stays a no-op until this runs.
 */

export interface LangfuseOptions {
  publicKey: string;
  secretKey: string;
  /** `https://cloud.langfuse.com` (EU region, data-protection.md §2). */
  baseUrl: string;
  environment?: string | undefined;
  release?: string | undefined;
  /** For tests: where spans go instead of Langfuse's OTLP endpoint. */
  exporter?: SpanExporter;
}

export interface Tracing {
  /** Sends what is still buffered; call before the process exits. */
  shutdown(): Promise<void>;
}

/**
 * Copies the trace's tenant, site, request and conversation onto every span when it starts: Langfuse
 * filters on attributes that are on every span of a trace (property mapping docs).
 */
export class TraceScopeProcessor implements SpanProcessor {
  onStart(span: Span, parentContext: Context): void {
    const scope = traceScopeOf(parentContext);
    if (!scope) return;
    span.setAttributes({
      [`${ATTR.traceMetadata}.tenant_id`]: scope.tenantId,
      [`${ATTR.traceMetadata}.site_id`]: scope.siteId,
      [ATTR.tags]: [`tenant:${scope.tenantId}`],
      ...(scope.requestId ? { [`${ATTR.traceMetadata}.request_id`]: scope.requestId } : {}),
      ...(scope.sessionId ? { [ATTR.session]: scope.sessionId } : {}),
    });
  }
  onEnd(_span: ReadableSpan): void {}
  async forceFlush(): Promise<void> {}
  async shutdown(): Promise<void> {}
}

/** Our spans only: there is no auto-instrumentation, and nothing else should reach Langfuse. */
export const ownSpansOnly = ({ otelSpan }: { otelSpan: ReadableSpan }) =>
  otelSpan.instrumentationScope.name === TRACER_NAME;

export function createLangfuseProcessor(options: LangfuseOptions): SpanProcessor {
  return new LangfuseSpanProcessor({
    publicKey: options.publicKey,
    secretKey: options.secretKey,
    baseUrl: options.baseUrl,
    ...(options.environment ? { environment: options.environment } : {}),
    ...(options.release ? { release: options.release } : {}),
    ...(options.exporter ? { exporter: options.exporter } : {}),
    shouldExportSpan: ownSpansOnly,
    // A second safety net: bodies are already redacted when set (tracing.ts).
    mask: ({ data }) => redactDeep(data),
    mediaUploadEnabled: false,
  });
}

/** Registers the global tracer provider with the given span processors (tests pass an in-memory one). */
export function startTracing(processors: SpanProcessor[]): Tracing {
  const provider = new NodeTracerProvider({
    spanProcessors: [new TraceScopeProcessor(), ...processors],
  });
  provider.register();
  return { shutdown: () => provider.shutdown() };
}
