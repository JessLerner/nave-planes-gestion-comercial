import assert from 'node:assert/strict';
import test from 'node:test';
import { departureNoticeRequirement, departureNoticeSendError } from '../../api/lib/departure-notice-policy';

const base = { legajo: null, is_coaching: false, is_freelance: false, administrative_status: null };

test('un legajo laboral requiere documento disponible para enviar', () => {
  const staff = { ...base, legajo: '123' };
  assert.equal(departureNoticeRequirement(staff), 'telegram');
  assert.match(departureNoticeSendError(staff, false)!, /telegrama/i);
  assert.equal(departureNoticeSendError(staff, true), null);
});

test('sin número laboral no exige telegrama, incluido Coaching y Freelance', () => {
  for (const staff of [base, { ...base, legajo: '  ' }, { ...base, is_coaching: true }, { ...base, administrative_status: 'coaching' }, { ...base, is_freelance: true }]) {
    assert.equal(departureNoticeSendError(staff, false), null);
  }
});

test('legajo con condición Coaching o Freelance requiere revisión aunque exista documento', () => {
  for (const staff of [{ ...base, legajo: '123', is_coaching: true }, { ...base, legajo: '123', administrative_status: 'coaching' }, { ...base, legajo: '123', is_freelance: true }]) {
    assert.equal(departureNoticeRequirement(staff), 'review');
    assert.match(departureNoticeSendError(staff, true)!, /revisión/i);
  }
});
