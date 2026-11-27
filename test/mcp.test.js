import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('stdio exposes editing tools and rejects malformed RAPID before controller access', async () => {
  const client = new Client({ name: 'compatibility-check', version: '1.0.0' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
    }));
    const { tools } = await client.listTools();
    for (const name of ['rs_ping', 'rs_write_module', 'rws_write_module']) {
      assert.ok(tools.some(tool => tool.name === name), name);
    }
    const result = await client.callTool({
      name: 'rs_write_module',
      arguments: { task: 'T_ROB1', module: 'Broken', code: 'MODULE Broken\nPROC main()\nENDMODULE' },
    });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result), /validation failed/i);
  } finally {
    await client.close();
  }
});


test('RWS supports a fetch-restricted controller port and preserves Digest request data', async () => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { rws, resetRwsSession } = await import('../dist/rws-client.js');
  const { getRwsUrl, setRwsUrl } = await import('../dist/config.js');
  const originalUrl = getRwsUrl();
  const received = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    received.push({ method: request.method, path: request.url, body, authorization: request.headers.authorization });
    if (!request.headers.authorization) {
      response.writeHead(401, { 'WWW-Authenticate': 'Digest realm="test", nonce="test-nonce", qop="auth"' });
      response.end();
      return;
    }
    response.writeHead(request.url === '/missing' ? 404 : 200);
    response.end(request.url === '/missing' ? 'missing resource' : 'controller response');
  });
  try {
    server.listen(6667, '127.0.0.1');
    await once(server, 'listening');
    setRwsUrl('http://127.0.0.1:6667');
    resetRwsSession();
    const result = await rws('POST', '/test', 'value=42', 'application/x-www-form-urlencoded');
    assert.equal(result.status, 200);
    assert.equal(result.body, 'controller response');
    assert.equal(received.length, 2);
    assert.deepEqual(received.map(({ method, path, body }) => ({ method, path, body })), [
      { method: 'POST', path: '/test', body: 'value=42' },
      { method: 'POST', path: '/test', body: 'value=42' },
    ]);
    assert.match(received[1].authorization, /^Digest /);
    await assert.rejects(rws('/missing'), error => error.status === 404 && error.body === 'missing resource');
  } finally {
    resetRwsSession();
    setRwsUrl(originalUrl);
    await new Promise(resolve => server.close(resolve));
  }
});
