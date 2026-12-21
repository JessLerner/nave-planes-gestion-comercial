import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scoringList} from './scoringList';
const rows = ['5-dic','06/12/26','2026-12-07','31/02/26',''].map((FECHA,i)=>({
  id:String(i),brand:'test',subscription_number:String(i),period:'2026-12',
  details:{FECHA,CLIENTE:['Zoe','Ángel','María','Nora',''][i]}
}));
const ids = (order:string,from='',to='') => scoringList(rows,order,from,to).map(r=>r.id).join('');
test('Fecha y valores sin fecha al final',()=>{
  assert.equal(ids('recent'),'21034');
  assert.equal(ids('old'),'01234');
});
test('Rango inclusivo, extremos abiertos y fechas inválidas',()=>{
  assert.equal(ids('recent','2026-12-05','2026-12-06'),'10');
  assert.equal(ids('recent','2026-12-07'),'2');
  assert.equal(ids('old','','2026-12-05'),'0');
});
test('Cliente en español y sin cambiar el origen',()=>{
  assert.equal(ids('az'),'12304');
  assert.equal(ids('za'),'03214');
  assert.equal(rows[0].id,'0');
});
