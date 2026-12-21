import { afterEach, describe, expect, it } from 'vitest';
import {
  addLogContext,
  configureLogs,
  errorChain,
  log,
  logError,
  withLogContext,
} from '../src/index.ts';

const lines: { level: string; entry: Record<string, unknown> }[] = [];
configureLogs({
  service: 'test',
  level: 'info',
  sink: (level, line) => lines.push({ level, entry: JSON.parse(line) }),
});
afterEach(() => {
  lines.length = 0;
});

describe('log', () => {
  it('writes one JSON object per line with level, service and time', () => {
    log.info('answer stored', { durationMs: 12 });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.entry).toMatchObject({ level: 'info', service: 'test', msg: 'answer stored' });
    expect(lines[0]?.entry.durationMs).toBe(12);
    expect(Date.parse(String(lines[0]?.entry.time))).not.toBeNaN();
  });

  it('skips levels below the minimum', () => {
    log.debug('noise');
    expect(lines).toHaveLength(0);
  });

  it('redacts e-mails, phone numbers, order numbers and IPs in the message and in fields', () => {
    log.warn('lookup for jana@example.cz from 192.0.2.7', {
      query: 'objednávka 2024001234, tel. +420 777 123 456',
      nested: { email: 'petr@example.com', list: ['10.0.0.1'] },
    });
    const text = JSON.stringify(lines[0]?.entry);
    for (const secret of ['jana@', '192.0.2.7', '2024001234', '777 123', 'petr@', '10.0.0.1']) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('[email]');
  });

  it('carries the request context across awaits, and fields added later', async () => {
    await withLogContext({ requestId: 'req-1' }, async () => {
      await new Promise((r) => setTimeout(r, 1));
      addLogContext({ tenantId: 'ten_1' });
      log.info('inside');
    });
    log.info('outside');
    expect(lines[0]?.entry).toMatchObject({ requestId: 'req-1', tenantId: 'ten_1' });
    expect(lines[1]?.entry.requestId).toBeUndefined();
  });

  it('logs errors by type and code only, never their message', () => {
    const cause = Object.assign(new Error('insert failed for jana@example.cz'), {
      name: 'DatabaseError',
      code: '23505',
    });
    logError('Answer not stored', new TypeError('value "secret question"', { cause }));
    expect(lines[0]?.level).toBe('error');
    expect(lines[0]?.entry.error).toBe('TypeError < DatabaseError(23505)');
    expect(JSON.stringify(lines[0]?.entry)).not.toContain('secret question');
    expect(errorChain('not an error')).toBe('unknown error');
  });

  it('caps long strings', () => {
    log.info('long', { text: 'a'.repeat(2000) });
    expect(String(lines[0]?.entry.text)).toHaveLength(500);
  });
});
