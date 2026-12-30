import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveScoringOperation, type ScoringEvidenceV1 } from './commercial-scoring-identity';

const evidence: ScoringEvidenceV1 = { schemaVersion: 1, sheetRowId: 'fixture', effectiveAt: null,
  brand: 'Citroën', givenNames: 'María  José', surnames: 'De la Cruz', model: 'C3' };
const sale = { operationId: 'one', brand: 'CITROEN', givenNames: 'Maria Jose', surnames: 'DE LA CRUZ', model: 'c3' };

test('requires four compatible fields and keeps unknown effective dates unknown', () => {
  assert.deepEqual(resolveScoringOperation(evidence, [sale]),
    { status: 'matched', linkMethod: 'four_fields', matchedFields: ['brand', 'givenNames', 'surnames', 'model'], operationId: 'one', effectiveAt: null });
  assert.equal(resolveScoringOperation(evidence, [{ ...sale, surnames: undefined }]).status, 'pending');
  assert.deepEqual(resolveScoringOperation(evidence, [sale, { ...sale, operationId: 'two' }]),
    { status: 'pending', reason: 'ambiguous' });
  assert.equal(resolveScoringOperation({ ...evidence, model: 'C4' }, [sale]).status, 'pending');
});

test('prioritizes explicit and exact matches, rejects contradictions and stays in scope', () => {
  assert.deepEqual(resolveScoringOperation({ ...evidence, explicitOperationId: 'outside' }, [sale]),
    { status: 'pending', reason: 'unmatched' });
  assert.deepEqual(resolveScoringOperation({ ...evidence, sx: 'SX1', model: 'C4' }, [{ ...sale, sx: 'SX1' }]),
    { status: 'pending', reason: 'contradiction' });
  assert.equal(resolveScoringOperation({ ...evidence, sx: 'SX1' }, [{ ...sale, sx: 'SX1' }]).status, 'matched');
});
