import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const api = runInNewContext(`${readFileSync('extension/fox-connector/period.js','utf8')}; ({foxPeriod,argentinaDay,nextArgentinaTime})`,{Intl,Date});
test('mes vigente cambia de noviembre a diciembre en medianoche de Argentina', () => {
  const november=api.foxPeriod({},new Date('2026-12-01T02:59:59Z'));
  const december=api.foxPeriod({},new Date('2026-12-01T03:00:00Z'));
  assert.equal(november.start,'2026-11-01'); assert.equal(november.end,'2026-11-30');
  assert.equal(december.start,'2026-12-01'); assert.equal(december.end,'2026-12-31');
  assert.equal(api.argentinaDay(new Date('2026-12-01T02:59:59Z')),'2026-11-30');
});
test('horario fijo argentino y período personalizado son independientes de la zona de la computadora', () => {
  assert.equal(new Date(api.nextArgentinaTime(new Date('2026-11-30T17:00:00Z'),'08:00')).toISOString(),'2026-12-01T11:00:00.000Z');
  const custom=api.foxPeriod({periodMode:'custom',start:'2026-10-15',end:'2026-11-10'},new Date('2026-12-01T12:00:00Z'));
  assert.equal(custom.start,'2026-10-15'); assert.equal(custom.end,'2026-11-10');
});
