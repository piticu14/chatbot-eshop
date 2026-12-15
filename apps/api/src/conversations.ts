import type { AnswerSource, ChatTurn } from '@eshop-chat/agent';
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
import { ApiError } from './errors.ts';
import type { Visitor } from './visitor-token.ts';

/** Earlier messages given to the model. B-07 replaces this with a token budget. */
const HISTORY_MESSAGES = 20;

const { conversations, messages, sites, tenants } = schema;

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
      defaultLocale: sites.defaultLocale,
      settings: sites.settings,
      tenantName: tenants.name,
      tenantStatus: tenants.status,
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
}

/** Stores the question and a pending answer, and returns the history for the model. */
export async function startAnswer(
  database: Database,
  visitor: Visitor,
  input: { origin: string | undefined; conversationId: string | undefined; text: string },
): Promise<StartedAnswer> {
  const { tenantId, siteId, visitorId } = visitor;
  return database.withTenant(tenantId, async (tx) => {
    const site = await requireSiteAccess(tx, visitor, input.origin);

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
      await tx
        .insert(conversations)
        .values({ id: conversationId, tenantId, siteId, visitorId, locale: site.defaultLocale });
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
    return {
      conversationId,
      messageId,
      turns: [...history, { role: 'user', text: input.text }],
    };
  });
}

async function loadHistory(tx: TenantTx, conversationId: string): Promise<ChatTurn[]> {
  const rows = await tx
    .select({ role: messages.role, text: messages.content })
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
  return rows.reverse();
}

export interface FinishedAnswer {
  status: 'complete' | 'cancelled' | 'error';
  text: string;
  products: ProductCard[];
  sources: AnswerSource[];
  model: string;
  latencyMs: number;
  ttftMs: number | null;
  errorCode: string | null;
}

export async function finishAnswer(
  database: Database,
  tenantId: string,
  messageId: string,
  answer: FinishedAnswer,
): Promise<void> {
  await database.withTenant(tenantId, (tx) =>
    tx
      .update(messages)
      .set({
        status: answer.status,
        content: answer.text,
        sources: [
          ...answer.products.map((p) => ({ kind: 'product', id: p.externalId, url: p.url })),
          ...answer.sources.map((s) => ({ kind: 'page', ...s })),
        ],
        model: answer.model,
        latencyMs: answer.latencyMs,
        ttftMs: answer.ttftMs,
        errorCode: answer.errorCode,
      })
      .where(eq(messages.id, messageId)),
  );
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
