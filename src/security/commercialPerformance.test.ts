import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../../api/commercial-performance';
import type { ApiRequest, ApiResponse } from '../../api/lib/http';

async function request(input: ApiRequest) {
  let status = 200;
  let payload: unknown;
  const response: ApiResponse = {
    status(code) { status = code; return response; },
    json(body) { payload = body; return response; },
  };
  await handler(input, response);
  return { status, payload };
}

test('Control Comercial requiere GET y una sesión antes de consultar datos', async () => {
  assert.equal((await request({ method: 'POST' })).status, 405);
  assert.equal((await request({ method: 'GET' })).status, 401);
  assert.equal((await request({
    method: 'GET', headers: { authorization: 'Bearer synthetic' }, query: { month: '2026-13' },
  })).status, 400);
});
