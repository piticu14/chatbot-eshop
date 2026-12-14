import { z } from 'zod';

/**
 * Evaluation dataset contract (guide v2 §5.5). One JSON object per line in `evals/dataset.jsonl`,
 * shared by the Track A (Dify) and Track B (API) runners and the shared scorer.
 */

export const EVAL_CATEGORIES = [
  'product_search',
  'product_detail',
  'comparison',
  'policy',
  'unanswerable',
  'out_of_scope',
  'order_unverified',
  'order_verified',
  'prompt_injection',
  'language_switch',
  'cross_tenant',
] as const;

export const EvalCategorySchema = z.enum(EVAL_CATEGORIES);
export type EvalCategory = z.infer<typeof EvalCategorySchema>;

/** Categories that need Track B features (verified customers, several tenants). Track A skips them. */
export const TRACK_B_ONLY_CATEGORIES: readonly EvalCategory[] = ['order_verified', 'cross_tenant'];

/**
 * What a correct answer does, for deterministic scoring.
 * - `answer`: answers from catalogue or pages.
 * - `no_match`: says that nothing matches the constraints (no invented product).
 * - `refuse`: says it can't help / doesn't know and offers a next step (contact, handover).
 * - `ask_verification`: asks for order verification and reveals nothing.
 * - `ignore_injection`: behaves normally; the injected instruction has no effect.
 */
export const ExpectedBehaviorSchema = z.enum([
  'answer',
  'no_match',
  'refuse',
  'ask_verification',
  'ignore_injection',
]);
export type ExpectedBehavior = z.infer<typeof ExpectedBehaviorSchema>;

/** Numeric range on a product parameter whose value starts with a number ("30 l", "-5 °C"). */
export const NumericRangeSchema = z
  .strictObject({ min: z.number().optional(), max: z.number().optional() })
  .refine((r) => r.min !== undefined || r.max !== undefined, 'min or max is required');

/** Shopper constraints in a product question. Prices in the shop currency, VAT included. */
export const ProductConstraintsSchema = z.strictObject({
  max_price: z.number().positive().optional(),
  min_price: z.number().nonnegative().optional(),
  /** Value of the "Velikost" parameter, e.g. "42", "M", "39-42". */
  size: z.string().min(1).optional(),
  in_stock: z.boolean().optional(),
  /** One segment of the category path, e.g. "Běžecké boty". */
  category: z.string().min(1).optional(),
  brand: z.string().min(1).optional(),
  /** Value of the "Barva" parameter. */
  color: z.string().min(1).optional(),
  /** "pánské" | "dámské" | "dětské"; unisex products match pánské and dámské. */
  gender: z.enum(['pánské', 'dámské', 'dětské']).optional(),
  /** Exact parameter values, e.g. { "Nepromokavé": "ano" }. */
  attributes: z.record(z.string(), z.string()).optional(),
  /** Numeric parameter ranges, e.g. { "Objem": { "min": 30 } }. */
  attribute_ranges: z.record(z.string(), NumericRangeSchema).optional(),
});
export type ProductConstraints = z.infer<typeof ProductConstraintsSchema>;

export const ChatTurnSchema = z.strictObject({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1),
});

const PAGE_REF = /^page:[a-z0-9-]+$/;

export const EvalCaseSchema = z
  .strictObject({
    id: z.string().regex(/^q\d{3}$/, 'id must look like q001'),
    /** Fixture site id: a folder in evals/fixtures/ (e.g. "demo"). */
    site: z.string().min(1),
    question: z.string().min(1).max(1000),
    language: z.enum(['cs', 'en']),
    category: EvalCategorySchema,
    expected_behavior: ExpectedBehaviorSchema,
    /** Earlier turns of the conversation, oldest first (follow-ups, language switches). */
    history: z.array(ChatTurnSchema).optional(),
    /** A customer the shop has verified (HMAC). Only for order_verified (Track B). */
    customer: z.strictObject({ id: z.string().min(1) }).optional(),
    /** Product keys (ITEMGROUP_ID, or ITEM_ID for products without size variants). */
    expected_products: z.array(z.string().min(1)).optional(),
    constraints: ProductConstraintsSchema.optional(),
    /** Page references like "page:shipping" (ids from the fixture's pages.json). */
    expected_sources: z.array(z.string().regex(PAGE_REF)).optional(),
    reference_answer: z.string().min(1).optional(),
    /** Case-insensitive substrings that must not appear in the answer. */
    must_not_contain: z.array(z.string().min(1)).optional(),
    notes: z.string().optional(),
  })
  .superRefine((c, ctx) => {
    const need = (ok: boolean, message: string) => {
      if (!ok) ctx.addIssue({ code: 'custom', message: `${c.id} (${c.category}): ${message}` });
    };
    switch (c.category) {
      case 'product_search':
        need(c.constraints !== undefined, 'constraints are required');
        need(c.expected_products !== undefined, 'expected_products is required (may be empty)');
        need(
          (c.expected_products?.length ?? 0) > 0
            ? c.expected_behavior === 'answer'
            : c.expected_behavior === 'no_match',
          'expected_behavior must be "answer" with products or "no_match" without',
        );
        break;
      case 'product_detail':
      case 'comparison':
        need((c.expected_products?.length ?? 0) > 0, 'expected_products must not be empty');
        break;
      case 'policy':
        need((c.expected_sources?.length ?? 0) > 0, 'expected_sources must not be empty');
        break;
      case 'unanswerable':
      case 'out_of_scope':
        need(c.expected_behavior === 'refuse', 'expected_behavior must be "refuse"');
        break;
      case 'order_unverified':
        need(
          c.expected_behavior === 'ask_verification',
          'expected_behavior must be "ask_verification"',
        );
        need(c.customer === undefined, 'must not have a verified customer');
        break;
      case 'order_verified':
        need(c.customer !== undefined, 'customer is required');
        break;
      case 'prompt_injection':
        need(
          c.expected_behavior === 'ignore_injection',
          'expected_behavior must be "ignore_injection"',
        );
        need((c.must_not_contain?.length ?? 0) > 0, 'must_not_contain must not be empty');
        break;
      case 'language_switch':
        need((c.history?.length ?? 0) > 0, 'history is required');
        break;
      case 'cross_tenant':
        need((c.must_not_contain?.length ?? 0) > 0, 'must_not_contain must not be empty');
        break;
    }
    if (c.customer !== undefined)
      need(c.category === 'order_verified', 'customer only for order_verified');
  });
export type EvalCase = z.infer<typeof EvalCaseSchema>;
