import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pinoHttp } from 'pino-http';
import { pinoHttpOptions } from './logging.js';

describe('pinoHttpOptions', () => {
  it('redacts credentials in request and response headers', async () => {
    const lines: string[] = [];
    const log = pinoHttp(pinoHttpOptions('info'), { write: (line: string) => lines.push(line) });
    const server = createServer((req, res) => {
      log(req, res);
      res.setHeader('set-cookie', 'refresh=secret-refresh; HttpOnly');
      res.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    await fetch(`http://127.0.0.1:${port}/login`, {
      headers: { authorization: 'Bearer secret-jwt', cookie: 'refresh=secret-refresh' },
    });
    await new Promise<void>((resolve) => server.close(() => resolve()));

    const entry = JSON.parse(lines.at(-1)!);
    expect(entry.req.headers.authorization).toBe('[REDACTED]');
    expect(entry.req.headers.cookie).toBe('[REDACTED]');
    expect(entry.res.headers['set-cookie']).toBe('[REDACTED]');
    expect(lines.join('')).not.toContain('secret');
  });

  it('skips automatic request logs for /healthz', async () => {
    const lines: string[] = [];
    const log = pinoHttp(pinoHttpOptions('info'), { write: (line: string) => lines.push(line) });
    const server = createServer((req, res) => {
      log(req, res);
      res.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    await fetch(`http://127.0.0.1:${port}/healthz`);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(lines).toEqual([]);
  });
});
