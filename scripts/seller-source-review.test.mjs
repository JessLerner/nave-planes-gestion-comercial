import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { buildReview, decisionsFor, fingerprint, ReviewConflict, validInput } from '../api/lib/seller-source-review.ts';
import { canUseOperationalEndpoint } from '../src/security/accountRoles.ts';

const staff = { id:randomUUID(), name:'Nombre de prueba', legajo:'X', team:'Prueba' };
const other = { ...staff,id:randomUUID(), legajo:'Y' };
const roster = [staff,other];
const record = { id:randomUUID(), date:'2026-12-04', alias:'Venta de prueba', team:'Equipo fuente' };
const hint = { fingerprint:fingerprint(record),candidate:createHash('sha256').update(staff.id).digest('hex') };

test('la revisión no se comparte con otros perfiles',()=>{
  for (const role of ['admin','gerente','supervisor','direccion','rrhh','administrativo','marketing',null]) {
    assert.equal(canUseOperationalEndpoint(role,'/api/seller-source-review'),role==='admin');
  }
});
test('propuestas privadas, selección explícita y vigencias sin arrastre entre meses',()=>{
  const records=[record,{...record,id:randomUUID(),date:'2026-11-28'}];
  const rows=buildReview(records,roster,[hint],[]);
  const row=rows.find(r=>r.period==='2026-12');
  assert.equal(row.status,'proposed');
  assert.equal(row.staffId,staff.id);
  assert.equal(rows.find(r=>r.period==='2026-11').status,'pending');
  const choice={key:row.key,staffId:other.id};
  const req={period:row.period,choices:[choice]};
  assert.ok(validInput(req));
  assert.ok(!validInput({...req,choices:[choice,choice]}));
  assert.ok(!validInput({...req,choices:[{...choice,alias:'otra referencia'}]}));
  const [decision]=decisionsFor(req,rows,roster);
  assert.equal(decision.staff_member_id,other.id);
  assert.equal(decision.valid_from,'2026-12-01');
  assert.equal(decision.valid_until,'2026-12-31');
  assert.throws(()=>decisionsFor({...req,period:'2026-11'},rows,roster), ReviewConflict);
  assert.throws(()=>decisionsFor(req,rows,[staff]),ReviewConflict);
  const changed=buildReview([{...record,team:'Cambio'}],roster,[hint],[]);
  assert.equal(changed[0].status,'pending');
  assert.throws(()=>decisionsFor(req,changed,roster), ReviewConflict);
  const overlap=buildReview(records,roster,[hint],[{alias:record.alias,start:'2026-12-02',end:null,kind:'plan',staff:staff.id}]);
  assert.equal(overlap.find(r=>r.period===row.period).status,'blocked');
  assert.throws(()=>decisionsFor(req,overlap,roster),ReviewConflict);
  assert.throws(()=>buildReview([record,record],roster,[],[]),ReviewConflict);
});
test('un mismo nombre en equipos diferentes no se resuelve automáticamente',()=>{
  const rows=buildReview([record,{...record,team:'Otro',id:randomUUID()}],roster,[hint],[]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].status,'blocked');
});
