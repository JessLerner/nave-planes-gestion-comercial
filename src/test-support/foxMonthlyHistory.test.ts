import assert from 'node:assert/strict';
import test from 'node:test';
import { foxHistoryScope, officialFoxMonth } from '../../api/lib/fox-monthly';
import { Pool } from 'pg';

test('sólo un mes completo explícitamente oficial entra en el historial', () => {
  assert.equal(officialFoxMonth(undefined,'2026-11-01','2026-11-30'),null);
  assert.equal(officialFoxMonth('custom','2026-11-01','2026-11-30'),null);
  assert.equal(officialFoxMonth('official_month','2026-11-01','2026-11-30'),'2026-11-01');
  assert.equal(officialFoxMonth('official_month','2028-02-01','2028-02-29'),'2028-02-01');
  assert.throws(()=>officialFoxMonth('official_month','2026-11-02','2026-11-30'));
  assert.throws(()=>officialFoxMonth('official_month','2026-11-01','2026-11-29'));
  assert.throws(()=>officialFoxMonth('unknown','2026-11-01','2026-11-30'));
});

test('historial usa responsables congelados y deniega alcance global implícito', () => {
  assert.equal(foxHistoryScope({role:'admin',staff_member_id:null})?.sql,'true');
  assert.equal(foxHistoryScope({role:'gerente',staff_member_id:'m'})?.sql,'h.manager_staff_id = $1');
  assert.equal(foxHistoryScope({role:'supervisor',staff_member_id:'s'})?.sql,'h.supervisor_staff_id = $1');
  assert.equal(foxHistoryScope({role:'supervisor',staff_member_id:null}),null);
  assert.equal(foxHistoryScope({role:'rrhh',staff_member_id:'r'}),null);
});

test('endpoint restringe los agregados a la jerarquía histórica y no expone identificadores', async context => {
  const previous = {database:process.env.DATABASE_URL,url:process.env.SUPABASE_URL,key:process.env.SUPABASE_ANON_KEY};
  process.env.DATABASE_URL='postgres://synthetic:synthetic@127.0.0.1:54322/synthetic';
  process.env.SUPABASE_URL='https://synthetic.invalid'; process.env.SUPABASE_ANON_KEY='synthetic';
  let metricQuery = '', metricParams:unknown[] = [];
  context.mock.method(globalThis,'fetch',async()=>Response.json({id:'synthetic-user'}));
  const query = async (sql:unknown,params?:unknown[])=>{
    const text=String(sql);
    if (/^(begin|commit|rollback)/i.test(text)) return {rows:[]} as never;
    if (text.includes('from public.profiles')) return {rows:[{role:'gerente',staff_member_id:'synthetic-manager'}]} as never;
    if (text.includes('to_regclass')) return {rows:[{table_name:'fox_monthly_runs'}]} as never;
    metricQuery=text; metricParams=params || [];
    return {rows:[{month:'2026-11',total_leads:7,sin_gestion:2,con_gestion:5,abiertos:4,cerrados:3,vendidos:1}]} as never;
  };
  context.mock.method(Pool.prototype,'query',query as never);
  context.mock.method(Pool.prototype,'connect',async()=>({query,release:()=>{}}) as never);
  try {
    const {default:handler}=await import('../../api/fox-monthly-history');
    let status=0; let payload:any;
    const res={status(n:number){status=n;return res;},json(value:unknown){payload=value;return res;}};
    await handler({method:'GET',headers:{authorization:'Bearer synthetic'},query:{}} as never,res as never);
    assert.equal(status,200); assert.equal(payload.months[0].total_leads,7);
    assert.match(metricQuery,/h\.manager_staff_id = \$1/); assert.deepEqual(metricParams,['synthetic-manager']);
    assert.doesNotMatch(JSON.stringify(payload),/synthetic-manager|fox_lead_id|fox_user_name/);
  } finally {
    for (const [key,value] of Object.entries({DATABASE_URL:previous.database,SUPABASE_URL:previous.url,SUPABASE_ANON_KEY:previous.key})) {
      if (value === undefined) delete process.env[key]; else process.env[key]=value;
    }
  }
});
