import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSafeFetch, isPublicAddress, type Resolve, readAll } from '../src/safe-fetch.ts';

let handler: RequestListener = (_q, s) => s.end();
let requests: string[] = [];
const server = createServer((q, s) => {
  requests.push(q.url ?? '');
  handler(q, s);
});
let host = '';
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const limits = { maxBytes: 1000, timeoutMs: 2000 };
const local = () => createSafeFetch({ allowPrivateHosts: [host] });
const serve = (next: RequestListener) => {
  handler = next;
  requests = [];
};

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.31.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:8.8.8.8',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
    '2001::1',
    '2001:db8::1',
    'nonsense',
  ])('blocks %s', (address) => expect(isPublicAddress(address)).toBe(false));
  it.each(['8.8.8.8', '172.32.0.1', '185.8.1.1', '2a00:1450:4014::1', '2606:4700::1111'])(
    'allows %s',
    (address) => expect(isPublicAddress(address)).toBe(true),
  );
});

describe('createSafeFetch', () => {
  it.each([
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://[::1]/',
    'http://localhost/',
    'http://[::ffff:127.0.0.1]/',
    'http://169.254.169.254/latest/meta-data',
    'file:///etc/passwd',
    'ftp://8.8.8.8/',
    'http://user:pass@8.8.8.8/',
    'nonsense',
  ])('refuses %s', async (url) => {
    await expect(createSafeFetch()(url, limits)).rejects.toMatchObject({ code: 'blocked_address' });
  });

  it('refuses a name with any private address', async () => {
    const resolve: Resolve = async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ];
    await expect(
      createSafeFetch({ resolve })('http://shop.example/', limits),
    ).rejects.toMatchObject({
      code: 'blocked_address',
    });
  });

  it('connects to the address it checked and asks DNS only once', async () => {
    serve((q, s) => s.end(q.headers.host));
    const port = host.split(':')[1];
    let asked = 0;
    const fetch = createSafeFetch({
      allowPrivateHosts: [`shop.example:${port}`],
      resolve: async () => {
        asked++;
        return [{ address: '127.0.0.1', family: 4 }];
      },
    });
    const response = await fetch(`http://shop.example:${port}/`, limits);
    expect(String(Buffer.from(await readAll(response)))).toBe(`shop.example:${port}`);
    expect(asked).toBe(1);
  });

  it('checks every redirect', async () => {
    serve((_q, s) => s.writeHead(302, { location: 'http://127.0.0.1:1/secret' }).end());
    await expect(local()(`http://${host}/`, limits)).rejects.toMatchObject({
      code: 'blocked_address',
    });
    serve((q, s) =>
      q.url === '/new' ? s.end('moved') : s.writeHead(301, { location: '/new' }).end(),
    );
    const response = await local()(`http://${host}/old`, limits);
    expect(response.url).toBe(`http://${host}/new`);
    response.discard();
    serve((_q, s) => s.writeHead(302, { location: '/' }).end());
    await expect(local()(`http://${host}/`, limits)).rejects.toThrow('too many times');
    expect(requests).toHaveLength(6);
  });

  it('decompresses, and limits the decompressed size', async () => {
    const send = (text: string) =>
      serve((_q, s) => s.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync(text)));
    send('ahoj');
    expect(String(Buffer.from(await readAll(await local()(`http://${host}/`, limits))))).toBe(
      'ahoj',
    );
    send('0'.repeat(1_000_000));
    await expect(readAll(await local()(`http://${host}/`, limits))).rejects.toMatchObject({
      code: 'too_large',
    });
  });

  it('fails when the connection is cut, also inside compressed data', async () => {
    for (const encoding of ['identity', 'gzip']) {
      const bytes = encoding === 'gzip' ? gzipSync('x'.repeat(500)) : Buffer.from('x'.repeat(500));
      serve((_q, s) => {
        s.writeHead(200, { 'content-encoding': encoding, 'content-length': bytes.length });
        s.write(bytes.subarray(0, 12), () => s.destroy());
      });
      const read = local()(`http://${host}/`, limits).then(readAll);
      await expect(read).rejects.toMatchObject({ code: 'unreachable' });
    }
  });

  it('stops after the time limit and when cancelled, without showing the address', async () => {
    serve((_q, s) => s.writeHead(200).write('x'));
    const slow = local()(`http://${host}/?token=secret`, { ...limits, timeoutMs: 100 }).then(
      readAll,
    );
    const error = await slow.catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'timeout' });
    expect(String(error)).not.toContain('secret');
    const controller = new AbortController();
    const cancelled = local()(`http://${host}/`, { ...limits, signal: controller.signal }).then(
      readAll,
    );
    setTimeout(() => controller.abort(new Error('stopped')), 50);
    await expect(cancelled).rejects.toThrow('stopped');
  });
});
