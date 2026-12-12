import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeHttpClient } from '../infrastructure/http/native-http-client';

describe('NodeHttpClient multipart bodies', () => {
  let server: http.Server | undefined;

  afterEach(async () => {
    if (!server) return;
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  });

  it('encodes a native FormData body with a boundary and text fields', async () => {
    let receivedContentType = '';
    let receivedBody = '';

    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        receivedContentType = String(req.headers['content-type'] ?? '');
        receivedBody = Buffer.concat(chunks).toString('utf8');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;

    const client = new NodeHttpClient({ timeout: 5000 });
    const form = new FormData();
    form.append('name', 'test');

    const response = await client.send({
      url: `http://127.0.0.1:${port}/echo`,
      method: 'POST',
      headers: {},
      body: form,
    });

    expect(response.status).toBe(200);
    expect(receivedContentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(receivedBody).toContain('Content-Disposition: form-data; name="name"');
    expect(receivedBody).toContain('\r\n\r\ntest\r\n');
  });
});
