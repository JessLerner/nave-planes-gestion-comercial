import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { externalPresentationRows } from './external-presentations';

const link = {
  operationId: 'own', brand: 'Peugeot', subscription: '123', scoringStatus: 'APROBADA',
  externalPresentedAt: null, internalConfirmedAt: null,
};
const sale = {
  id: 'own', brand: 'Peugeot', subscription_number: '123', client_name: 'Persona de prueba',
  confirmed_at: null,
};

test('shows a linked external record with its observed result and no date assumption', () => {
  const [row] = externalPresentationRows([link], [sale]);
  assert.equal(row.external_presented_at, null);
  assert.equal(row.scoring_status, 'APROBADO');
  assert.equal(externalPresentationRows([{ ...link, scoringStatus: null }], [sale])[0].scoring_status, null);
  assert.equal(externalPresentationRows([{ ...link, scoringStatus: 'Detalle no catalogado' }], [sale])[0].scoring_status, null);
});

test('excludes internal, out-of-scope and ambiguous records', () => {
  assert.deepEqual(externalPresentationRows([link], [{ ...sale, confirmed_at: '2026-12-29' }]), []);
  assert.deepEqual(externalPresentationRows([link], [{ ...sale, id: 'foreign' }]), []);
  assert.deepEqual(externalPresentationRows([link, link], [sale]), []);
});
