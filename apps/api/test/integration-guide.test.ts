import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CustomerIdentitySchema, OrderLookupResponseSchema } from '@eshop-chat/contracts';
import { describe, expect, it } from 'vitest';
import { GUIDE_DIR, staleFiles } from '../src/cli/integration-guide.ts';

/** docs/integration-guide is generated from these contracts (B-10). */
describe('integration guide', () => {
  it('matches the contracts (run `pnpm --filter api integration-guide`)', () => {
    expect(staleFiles()).toEqual([]);
  });

  it('test vectors fit the contracts', () => {
    const vectors = JSON.parse(readFileSync(new URL('test-vectors.json', GUIDE_DIR), 'utf8'));
    for (const { id, issuedAt, signature } of [vectors.customer, vectors.nonAscii]) {
      expect(CustomerIdentitySchema.safeParse({ id, issuedAt, signature }).success).toBe(true);
    }
  });

  it('an order answer with fields beyond the contract is refused', () => {
    const order = { number: '1', status: 'shipped', items: [] };
    expect(OrderLookupResponseSchema.safeParse({ order }).success).toBe(true);
    expect(
      OrderLookupResponseSchema.safeParse({ order: { ...order, email: 'a@b.cz' } }).success,
    ).toBe(false);
  });

  const example = (path: string) => fileURLToPath(new URL(`examples/${path}`, GUIDE_DIR));
  const installed = (command: string) => {
    try {
      execFileSync(command, ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  it.each([
    ['JavaScript', process.execPath, 'javascript/eshopchat.mjs'],
    ['Python', 'python3', 'python/eshopchat.py'],
    ['PHP', 'php', 'php/eshopchat.php'],
  ])('the %s example signs and checks like the API', (_name, command, path) => {
    if (!installed(command)) return; // checked where the runtime exists (CI has all three)
    const out = execFileSync(command, [example(path), '--self-test'], { encoding: 'utf8' });
    expect(out.trim().split('\n')).toHaveLength(10);
    expect(out).not.toContain('FAIL');
  });
});
