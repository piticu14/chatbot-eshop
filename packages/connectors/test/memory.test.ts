import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);

describe('big feeds (guide v2 S-03)', () => {
  it('streams a 50,000-item feed in under 200 MB RAM', { timeout: 120_000 }, async () => {
    // Separate process so the measurement is the parser's peak RSS, not Vitest's.
    const { stdout } = await run(process.execPath, [
      join(import.meta.dirname, 'memory', 'heureka-50k.ts'),
    ]);
    const result = JSON.parse(stdout.trim()) as { count: number; maxRssMb: number; feedMb: number };
    console.log(`50k feed: ${result.feedMb} MB parsed with peak RSS ${result.maxRssMb} MB`);
    expect(result.count).toBe(50_000);
    expect(result.feedMb).toBeGreaterThan(result.maxRssMb / 4); // the feed is not trivially small
    expect(result.maxRssMb).toBeLessThan(200);
  });
});
