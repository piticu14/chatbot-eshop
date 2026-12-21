import {
  type AnswerReport,
  type AnswerSource,
  CAPABILITIES,
  type Capability,
  type ChatTurn,
  type ShopProfile,
  type SourceNote,
} from '@eshop-chat/agent';
import {
  type FeedbackRequest,
  type ProductCard,
  type PublicSite,
  SiteSettingsSchema,
} from '@eshop-chat/contracts';
import {
  and,
  type Database,
  desc,
  eq,
  inArray,
  ne,
  newId,
  schema,
  type TenantTx,
} from '@eshop-chat/db';
import { checkBudget, recordUsage } from './budget.ts';
import { ApiError } from './errors.ts';
import type { Visitor } from './visitor-token.ts';

/** Earlier messages loaded; the agent trims them to its token budget (HISTORY_TOKEN_BUDGET). */
const HISTORY_MESSAGES = 40;

const { conversations, messages, sites, tenants, toolCalls } = schema;

/**
 * Checks what may have changed since the token was issued: the shop may be suspended, or the origin
 * removed from the allowlist. Returns the site.
 */
export async function requireSiteAccess(
  tx: TenantTx,
  visitor: Visitor,
  origin: string | undefined,
) {
  const [site] = await tx
    .select({
      allowedOrigins: sites.allowedOrigins,
      capabilities: sites.capabilities,
      defaultLocale: sites.defaultLocale,
      settings: sites.settings,
      siteSecretEncrypted: sites.siteSecretEncrypted,
      tenantName: tenants.name,
      tenantStatus: tenants.status,
      monthlyBudgetUsd: tenants.monthlyBudgetUsd,
    })
    .from(sites)
    .innerJoin(tenants, eq(tenants.id, sites.tenantId))
    .where(eq(sites.id, visitor.siteId));
  assertAllowed(site, origin);
  return site;
}

/** Loads what the widget shows about the shop, after the same access check. */
export async function loadPublicSite(
  database: Database,
  visitor: Visitor,
  origin: string | undefined,
): Promise<PublicSite> {
  const site = await database.withTenant(visitor.tenantId, (tx) =>
    requireSiteAccess(tx, visitor, origin),
  );
  // Wrong settings must not take the chat down; the widget then shows no contact details.
  const settings = SiteSettingsSchema.safeParse(site.settings).data;
  return {
    shopName: site.tenantName,
    locale: site.defaultLocale,
    handover: settings?.handover ?? {},
    ...(settings?.privacyUrl ? { privacyUrl: settings.privacyUrl } : {}),
  };
}

/** The same answer for an unknown site and a foreign origin, so site keys cannot be probed. */
export function assertAllowed<T extends { allowedOrigins: string[]; tenantStatus: string }>(
  site: T | undefined,
  origin: string | undefined,
): asserts site is T {
  if (!site || !origin || !site.allowedOrigins.includes(origin)) {
    throw new ApiError(403, 'origin_not_allowed', 'This website may not use the chat');
  }
  if (site.tenantStatus !== 'active') {
    throw new ApiError(403, 'chat_unavailable', 'Chat is not available for this shop');
  }
}

export interface StartedAnswer {
  conversationId: string;
  messageId: string;
  turns: ChatTurn[];
  /** Shopper messages in the conversation so far, including this one (model routing). */
  shopperTurns: number;
  shop: ShopProfile;
  capabilities: Capability[];
  /** With the `orders` capability: where and with which secret to look orders up (B-10). */
  orderLookup?: { url: string; secretEncrypted: string } | undefined;
  /** The tenant's monthly budget in USD (its own, or the default). */
  budgetUsd: number;
  newConversation: boolean;
}

export interface BudgetSettings {
  /** For tenants without their own `monthly_budget_usd`. */
  defaultMonthlyUsd: number;
  /** Reserved for each running answer; the agent keeps an answer below it (B-08). */
  answerCeilingUsd: number;
}

/**
 * Checks the budget, stores the question and a pending answer, and returns the history for the
 * model. Over budget, nothing is stored except the alert, and the shopper gets `budget_exhausted`.
 */
export async function startAnswer(
  database: Database,
  visitor: Visitor,
  input: {
    origin: string | undefined;
    conversationId: string | undefined;
    text: string;
    /** Keyed hash of the verified customer, stored with a new conversation (B-10). */
    customerRef?: string | undefined;
  },
  budget: BudgetSettings,
): Promise<StartedAnswer> {
  const { tenantId, siteId, visitorId } = visitor;
  // The refusal is thrown after the transaction, so the alert it records is kept.
  const started = await database.withTenant(
    tenantId,
    async (tx): Promise<StartedAnswer | undefined> => {
      const site = await requireSiteAccess(tx, visitor, input.origin);
      const budgetUsd = site.monthlyBudgetUsd ?? budget.defaultMonthlyUsd;
      const check = await checkBudget(tx, tenantId, budgetUsd, budget.answerCeilingUsd);
      if (!check.allowed) return undefined;

      let conversationId = input.conversationId;
      let history: ChatTurn[] = [];
      if (conversationId) {
        // RLS separates shops; the visitor check separates shoppers of the same shop.
        const updated = await tx
          .update(conversations)
          .set({ lastMessageAt: new Date() })
          .where(
            and(
              eq(conversations.id, conversationId),
              eq(conversations.siteId, siteId),
              eq(conversations.visitorId, visitorId),
            ),
          );
        if (updated.rowCount !== 1) {
          throw new ApiError(404, 'conversation_not_found', 'Conversation not found');
        }
        history = await loadHistory(tx, conversationId);
      } else {
        conversationId = newId('conversation');
        await tx.insert(conversations).values({
          id: conversationId,
          tenantId,
          siteId,
          visitorId,
          locale: site.defaultLocale,
          ...(input.customerRef ? { customerRef: input.customerRef } : {}),
        });
      }

      // Both rows get the same timestamp; the monotonic IDs keep the question before the answer.
      const questionId = newId('message');
      const messageId = newId('message');
      await tx.insert(messages).values([
        {
          id: questionId,
          tenantId,
          conversationId,
          role: 'user',
          content: input.text,
          status: 'complete',
        },
        {
          id: messageId,
          tenantId,
          conversationId,
          role: 'assistant',
          content: '',
          status: 'pending',
        },
      ]);
      // Wrong settings must not take the chat down; the prompt then has no contact details.
      const settings = SiteSettingsSchema.safeParse(site.settings).data;
      // Orders need all three: the capability, the shop's webhook and a site secret to sign with.
      const orderLookup =
        site.capabilities.includes('orders') && settings?.orderLookupUrl && site.siteSecretEncrypted
          ? { url: settings.orderLookupUrl, secretEncrypted: site.siteSecretEncrypted }
          : undefined;
      return {
        conversationId,
        messageId,
        turns: [...history, { role: 'user', text: input.text }],
        shopperTurns: history.filter((t) => t.role === 'user').length + 1,
        shop: {
          name: site.tenantName,
          ...(settings?.shopUrl ? { url: settings.shopUrl } : {}),
          locale: site.defaultLocale,
          contact: settings?.handover ?? {},
          ...(settings?.tone ? { tone: settings.tone } : {}),
          ...(settings?.topics?.length ? { topics: settings.topics } : {}),
        },
        capabilities: CAPABILITIES.filter(
          (c) => site.capabilities.includes(c) && (c !== 'orders' || orderLookup),
        ),
        orderLookup,
        budgetUsd,
        newConversation: !input.conversationId,
      };
    },
  );
  if (!started) {
    throw new ApiError(503, 'budget_exhausted', 'The assistant is not available at the moment');
  }
  return started;
}

async function loadHistory(tx: TenantTx, conversationId: string): Promise<ChatTurn[]> {
  const rows = await tx
    .select({ role: messages.role, text: messages.content, sources: messages.sources })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        inArray(messages.status, ['complete', 'cancelled']),
        ne(messages.content, ''),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(HISTORY_MESSAGES);
  return rows.reverse().map(({ role, text, sources }) => {
    const notes = role === 'assistant' ? sourceNotes(sources) : [];
    return notes.length ? { role, text, sources: notes } : { role, text };
  });
}

/** Stored `sources` back to notes; anything unexpected is skipped (older rows, manual edits). */
function sourceNotes(sources: unknown[] | null): SourceNote[] {
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  return (sources ?? []).flatMap((raw): SourceNote[] => {
    if (typeof raw !== 'object' || raw === null) return [];
    const s = raw as Record<string, unknown>;
    const id = str(s.id);
    const url = str(s.url);
    if (!id || !url) return [];
    if (s.kind === 'page') return [{ kind: 'page', id, url, title: str(s.title) ?? id }];
    if (s.kind !== 'product') return [];
    const name = str(s.name);
    const price = str(s.price);
    const availability = str(s.availability);
    return [
      {
        kind: 'product',
        id,
        url,
        ...(name ? { name } : {}),
        ...(price ? { price } : {}),
        ...(availability ? { availability } : {}),
      },
    ];
  });
}

export interface FinishedAnswer {
  status: 'complete' | 'cancelled' | 'error';
  text: string;
  products: ProductCard[];
  sources: AnswerSource[];
  model: string;
  latencyMs: number;
  ttftMs: number | null;
  /** First status or text part (B-08); stored in `diagnostics`. */
  firstActivityMs?: number | null;
  errorCode: string | null;
  /** Real models only: tokens, cost, routing, tool calls and post-check findings. */
  report?: AnswerReport | undefined;
}

export async function finishAnswer(
  database: Database,
  visitor: Visitor,
  started: Pick<StartedAnswer, 'messageId' | 'budgetUsd' | 'newConversation'>,
  answer: FinishedAnswer,
): Promise<void> {
  const { report } = answer;
  const { tenantId } = visitor;
  const { messageId } = started;
  await database.withTenant(tenantId, async (tx) => {
    await tx
      .update(messages)
      .set({
        status: answer.status,
        content: answer.text,
        // With a report: the product keys, names and prices the answer showed (history notes).
        sources: report?.sources.length
          ? report.sources
          : [
              ...answer.products.map((p) => ({ kind: 'product', id: p.externalId, url: p.url })),
              ...answer.sources.map((s) => ({ kind: 'page', ...s })),
            ],
        model: report?.model ?? answer.model,
        latencyMs: answer.latencyMs,
        ttftMs: answer.ttftMs,
        errorCode: answer.errorCode,
        ...(report
          ? {
              inputTokens: report.usage.inputTokens,
              cachedTokens: report.usage.cacheReadTokens,
              outputTokens: report.usage.outputTokens,
              costUsd: Number(report.costUsd.toFixed(6)),
              inferenceGeo: report.inferenceGeo,
              diagnostics: {
                route: report.route,
                toolRounds: report.toolRounds,
                limits: report.limits,
                firstActivityMs: answer.firstActivityMs ?? null,
                stopReason: report.stopReason,
                cacheWriteTokens: report.usage.cacheWriteTokens,
                unverifiedLinks: report.unverifiedLinks,
                mismatchedLinks: report.mismatchedLinks,
                prefetch: report.prefetch,
              },
            }
          : {}),
      })
      .where(eq(messages.id, messageId));
    if (report?.toolCalls.length) {
      await tx.insert(toolCalls).values(
        report.toolCalls.map((call) => ({
          tenantId,
          messageId,
          tool: call.tool,
          arguments: call.arguments,
          status: call.status,
          durationMs: call.durationMs,
        })),
      );
    }
    await recordUsage(tx, {
      tenantId,
      siteId: visitor.siteId,
      newConversation: started.newConversation,
      report,
      budgetUsd: started.budgetUsd,
    });
  });
}

/** Stores thumbs up or down, only for an answer in one of this visitor's own conversations. */
export async function setFeedback(
  database: Database,
  visitor: Visitor,
  messageId: string,
  input: { origin: string | undefined; feedback: FeedbackRequest['feedback'] },
): Promise<void> {
  await database.withTenant(visitor.tenantId, async (tx) => {
    await requireSiteAccess(tx, visitor, input.origin);
    const own = tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.siteId, visitor.siteId),
          eq(conversations.visitorId, visitor.visitorId),
        ),
      );
    const updated = await tx
      .update(messages)
      .set({ feedback: input.feedback })
      .where(
        and(
          eq(messages.id, messageId),
          eq(messages.role, 'assistant'),
          inArray(messages.conversationId, own),
        ),
      );
    if (updated.rowCount !== 1) throw new ApiError(404, 'message_not_found', 'Message not found');
  });
}
