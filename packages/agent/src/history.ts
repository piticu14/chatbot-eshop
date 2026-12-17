import type Anthropic from '@anthropic-ai/sdk';
import type { ChatTurn, SourceNote } from './answer.ts';
import { languageReminder } from './prompt.ts';

/**
 * Turns the stored conversation into Claude messages (guide B-07): newest turns first until the
 * token budget is spent, each earlier answer with a short note of its sources (Track A failure 3),
 * and the language rule repeated after the new question (Track A failure 2).
 */
export const HISTORY_TOKEN_BUDGET = 3000;

/** About 3 characters per token for Czech with the newer tokenizer: errs on the side of less history. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 3);

export function trimHistory(turns: ChatTurn[], budget = HISTORY_TOKEN_BUDGET): ChatTurn[] {
  const question = turns.at(-1);
  if (!question) return [];
  const kept: ChatTurn[] = [];
  let used = estimateTokens(question.text);
  for (let i = turns.length - 2; i >= 0; i--) {
    const turn = turns[i] as ChatTurn;
    const cost = estimateTokens(turn.text) + estimateTokens(sourceNote(turn.sources) ?? '');
    if (used + cost > budget) break;
    used += cost;
    kept.unshift(turn);
  }
  // The API needs a user message first.
  while (kept[0]?.role === 'assistant') kept.shift();
  return [...kept, question];
}

export function toMessages(turns: ChatTurn[]): Anthropic.Beta.BetaMessageParam[] {
  const trimmed = trimHistory(turns);
  const messages: Anthropic.Beta.BetaMessageParam[] = trimmed.map((turn) => {
    if (turn.role === 'user') return { role: 'user', content: neutralise(turn.text) };
    const note = sourceNote(turn.sources);
    return {
      role: 'assistant',
      content: [
        { type: 'text', text: turn.text },
        ...(note ? [{ type: 'text' as const, text: note }] : []),
      ],
    };
  });
  const question = trimmed.at(-1)?.text ?? '';
  // A mid-conversation system message: operator authority, and it leaves the cached prefix intact.
  messages.push({ role: 'system', content: languageReminder(question) });
  return messages;
}

/** Tags only the system may write. In shopper text they are made harmless, so they cannot be faked. */
const SYSTEM_TAGS = /<(\/?)(answer_sources|prefetched_search)\b/gi;
export const neutralise = (text: string) => text.replace(SYSTEM_TAGS, '‹$1$2');

export function sourceNote(sources: SourceNote[] | undefined): string | undefined {
  if (!sources?.length) return undefined;
  const lines = sources.map((s) =>
    s.kind === 'page'
      ? `- page "${s.title}" ${s.url}`
      : `- product ${s.id}${s.name ? ` "${s.name}"` : ''}${s.price ? `, ${s.price}` : ''}${s.availability ? `, ${s.availability}` : ''} ${s.url}`,
  );
  return `<answer_sources>\nAdded by the system: what this answer was based on, at that time.\n${lines.join('\n')}\n</answer_sources>`;
}
