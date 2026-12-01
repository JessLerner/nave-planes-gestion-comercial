import assert from 'node:assert/strict';
import test from 'node:test';
import { manualCircularPlan, reviewedCircularFields, startCircularReview } from './peugeotCircularReview';

test('un plan manual empieza vacío y sólo envía campos seleccionados', () => {
  const plan = manualCircularPlan('review-1');
  const review = startCircularReview(plan);
  assert.deepEqual(review.fields, []);
  assert.throws(() => reviewedCircularFields(plan, review), /Marcá los campos/);
  assert.throws(() => reviewedCircularFields(plan, { ...review, fields: ['basicValue'] }), /Completá/);
  assert.deepEqual(reviewedCircularFields({ ...plan, model: 'Ejemplo' }, { ...review, fields: ['model', 'basicValue'], amounts: { ...review.amounts, basicValue: '1.234,56' } }),
    { model: 'Ejemplo', basicValue: 1234.56 });
});

test('exige resolver cada sellado y conserva el total oficial con centavos', () => {
  const plan = { ...manualCircularPlan('review-2'), segments: [{ from: 2, to: 12, quotaValue: 505985.25 }] };
  const review = startCircularReview(plan);
  assert.throws(() => reviewedCircularFields(plan, review), /sellado incluido, adicional o sin sellado/);
  assert.deepEqual(reviewedCircularFields(plan, { ...review, segments: '2-12: 505.985,25 | 25,10 | incluido; 13-84: 500.000,50 | sin sellado' }), {
    segments: [{ from: 2, to: 12, quotaValue: 505960.15, stampValue: 25.1 }, { from: 13, to: 84, quotaValue: 500000.5, stampValue: 0 }],
  });
  assert.deepEqual(reviewedCircularFields(plan, { ...review, segments: '2-12: 505.985,25 | 25,10 | adicional' }), {
    segments: [{ from: 2, to: 12, quotaValue: 505985.25, stampValue: 25.1 }],
  });
});
