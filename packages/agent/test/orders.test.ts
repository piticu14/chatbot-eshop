import { describe, expect, it } from 'vitest';
import { PROMPT_VERSION } from '../src/prompt-version.ts';
import type { OrderStatusInput, OrderStatusResult } from '../src/shop-tools.ts';
import { fakeTools } from '../src/testing.ts';
import { runTool, toolDefinitions } from '../src/tools.ts';

/** B-10: the get_order_status tool. The API decides who may see an order; this is the agent side. */

const signal = new AbortController().signal;
const order = {
  number: '2026001234',
  status: 'shipped' as const,
  carrier: 'PPL',
  trackingUrl: 'https://tracking.example/ppl/DEMO1234',
};

function withOrders(result: OrderStatusResult) {
  const seen: OrderStatusInput[] = [];
  const tools = fakeTools({
    capabilities: ['products', 'pages', 'orders'],
    async getOrderStatus(input) {
      seen.push(input);
      return result;
    },
  });
  return { tools, seen };
}

const call = (input: unknown) => ({ id: 'tu_1', name: 'get_order_status', input });
const content = (o: Awaited<ReturnType<typeof runTool>>) =>
  JSON.parse(o.result.content as string) as Record<string, unknown>;

describe('get_order_status', () => {
  it('is offered only with the orders capability, after the other tools', () => {
    const names = (caps: Parameters<typeof toolDefinitions>[0]) =>
      toolDefinitions(caps).map((t) => t.name);
    expect(names(['products', 'pages'])).not.toContain('get_order_status');
    expect(names(['products', 'pages', 'orders'])).toEqual([
      'search_products',
      'get_product',
      'search_pages',
      'get_order_status',
    ]);
    // The tool takes no customer, tenant or site: those are bound in ShopTools.
    const tool = toolDefinitions(['orders'])[0];
    expect(Object.keys(tool?.input_schema.properties ?? {})).toEqual(['orderNumber', 'email']);
    expect(PROMPT_VERSION).toMatch(/^[0-9a-f]{12}$/);
  });

  it('is unknown without the capability or without a lookup', async () => {
    const noCapability = fakeTools({
      async getOrderStatus() {
        throw new Error('must not be called');
      },
    });
    const a = await runTool(call({ orderNumber: '2026001234' }), noCapability, signal);
    expect(a.record.status).toBe('error');
    expect(content(a).error).toMatch(/unknown tool/);
    const noLookup = fakeTools({ capabilities: ['products', 'pages', 'orders'] });
    const b = await runTool(call({ orderNumber: '2026001234' }), noLookup, signal);
    expect(content(b).error).toMatch(/unknown tool/);
  });

  it('passes the number and e-mail, and gives the order to the model', async () => {
    const { tools, seen } = withOrders({ kind: 'found', order });
    const out = await runTool(
      call({ orderNumber: ' 2026001234 ', email: 'jana.novakova@example.com' }),
      tools,
      signal,
    );
    expect(seen).toEqual([{ orderNumber: '2026001234', email: 'jana.novakova@example.com' }]);
    expect(content(out).order).toEqual(order);
    expect(out.record).toMatchObject({ tool: 'get_order_status', status: 'ok' });
    // The stored arguments never keep the e-mail or the order number.
    expect(JSON.stringify(out.record.arguments)).not.toMatch(/2026001234|jana/);
  });

  it.each([
    ['not_found', /Do not say whether/],
    ['needs_verification', /Ask the shopper for the e-mail/],
    ['too_many_lookups', /shop's contact/],
  ] as const)('%s: no order data, a note on what to do', async (kind, note) => {
    const { tools } = withOrders({ kind });
    const out = await runTool(call({ orderNumber: '2026001234' }), tools, signal);
    const body = content(out);
    expect(body.order).toBeUndefined();
    expect(String(body.note)).toMatch(note);
    expect(out.record.status).toBe('ok');
  });

  it('a failed lookup is an error result', async () => {
    const { tools } = withOrders({ kind: 'unavailable' });
    const out = await runTool(call({ orderNumber: '2026001234' }), tools, signal);
    expect(out.result.is_error).toBe(true);
    expect(out.record.status).toBe('error');
  });

  it('rejects arguments it does not know, such as a customer ID', async () => {
    const { tools, seen } = withOrders({ kind: 'found', order });
    const out = await runTool(
      call({ orderNumber: '2026001234', customerId: 'cust-1002' }),
      tools,
      signal,
    );
    expect(content(out).error).toBe('invalid arguments');
    const bad = await runTool(call({ orderNumber: '1', email: 'not an e-mail' }), tools, signal);
    expect(content(bad).error).toBe('invalid arguments');
    expect(seen).toEqual([]);
  });
});
