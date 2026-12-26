import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import worker from '../../cloudflare/worker';
import { scoringTeamSelection } from '../../src/services/scoring/teamSelection';
import type { ScoringSourceRow } from '../../src/types';

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('Scoring: el servidor limita las filas por VENDEDOR y resuelve motivos sólo después del alcance', async t => {
  let role = 'supervisor';
  const data = ['Equipo Uno', 'Equipo Dos', 'Externo Tres', '', 'Solo'].map((name, i) => ({
    id: String(i), brand: 'fiat', period: '2026-12', subscription_number: 'misma-sx',
    details: { VENDEDOR: name, SUPERVISOR: 'NAVE.PLAN', 'MOTIVO RECHAZO 1': i < 2 ? 'RL-001' : 'RL-002' },
  }));
  t.mock.method(Pool.prototype, 'query', async (sql: string, args: unknown[]) => {
    if (sql.includes('from public.profiles ')) return { rows: [{ id: 'actor', role, staff_member_id: 'legajo' }] };
    assert.doesNotMatch(sql, /sales_operations/);
    assert.match(sql, /join teams t on t\.id=s\.team_id/);
    if (role === 'direccion') {
      assert.match(sql, /where \$3 in \('admin','direccion'\)/);
      assert.doesNotMatch(sql, /insert into|select target,name from choices/);
    }
    if (sql.includes('select target,name from choices')) return { rows: [{target:'vendedor:fixture',name:'Prueba'}] };
    assert.deepEqual(args.slice(1), ['actor',role,'legajo']);
    const refs = JSON.parse(String(args[0])) as {key:string;vendor:string}[];
    assert.deepEqual(refs.map(r=>r.vendor), ['Equipo Uno', 'Equipo Dos', 'Externo Tres','Solo']);
    assert.doesNotMatch(String(args[0]), /misma-sx|NAVE.PLAN|RL-001/);
    return { rows: refs.slice(0,role==='admin'||role==='direccion'?4:role==='supervisor'?1:2).map(({key},i)=>({
      key,manual:false,revision:0,target:i===3?null:'vendedor:fixture',team_id:i===3?null:'team-'+i,
    })) };
  });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ id: 'actor' }));
  for (const [profile, ids] of [['supervisor', ['0']], ['gerente', ['0','1']], ['rrhh', []],
    ['admin', ['0','1','2','3','4']], ['direccion', ['0','1','2','3','4']]] as const) {
    role = profile;
    const response = await worker.fetch(new Request('https://test.invalid/api/operational-data?view=scoring',
      { headers: { authorization: 'Bearer fixture' } }), {
      ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
      DATABASE_URL: 'postgres://mock.invalid/test', SUPABASE_URL: 'https://auth.invalid',
      SUPABASE_PUBLISHABLE_KEY: 'fixture',
      SCORING_SNAPSHOT_KV: {
        async get() { return JSON.stringify({ refreshed_at: new Date().toISOString(), rows: data,
          catalog: { 'RL-001': 'visible', 'RL-002': 'exclusivo' } }); },
        async put() { throw new Error('unexpected write'); },
      },
    });
    if (role==='rrhh') { assert.equal(response.status,403); continue; }
    assert.equal(response.status, 200);
    const body = await response.json() as { data: { scoring_rows: ScoringSourceRow[] } };
    const rows = body.data.scoring_rows;
    assert.deepEqual(rows.map(row => row.id), ids);
    const selection = (team: string) => scoringTeamSelection(rows, team, role);
    assert.deepEqual(selection('all').rows.map(row => row.id), ids);
    assert.equal(selection('all').canFilterPending, role === 'admin' || role === 'direccion');
    assert.equal(selection('team-0').canFilterPending, false);
    assert.deepEqual(selection('team-0').rows.map(row => row.id), ['0']);
    assert.deepEqual(selection('team-1').rows.map(row => row.id), [role === 'supervisor' ? '0' : '1']);
    assert.deepEqual(selection('team-2').rows.map(row => row.id),
      role === 'supervisor' ? ['0'] : role === 'gerente' ? [] : ['2']);
    assert.deepEqual(selection('team-0').rows.map(row => row.id), ['0']);
    if (profile === 'direccion') {
      assert.doesNotMatch(JSON.stringify(body), /assignment|scoring_choices|vendedor:fixture|revision/);
      assert.deepEqual(body.data.scoring_rows, data.map((row,i)=>({
        ...row, ...(i<3 ? { teamId: 'team-'+i } : {}), ...(i===4 ? {unlinked:true} : {}),
        rejections: { 'MOTIVO RECHAZO 1': [{code:i<2?'RL-001':'RL-002',description:i<2?'visible':'exclusivo'}] },
      })));
      const denied = await worker.fetch(new Request('https://test.invalid/api/operational-data?view=scoring',
        {method:'POST',headers:{authorization:'Bearer fixture','content-type':'application/json'},
          body:JSON.stringify({key:'a'.repeat(64),revision:0,target:null})}), {
        ASSETS:{fetch:async()=>new Response(null,{status:404})},
        DATABASE_URL:'postgres://mock.invalid/test',SUPABASE_URL:'https://auth.invalid',SUPABASE_PUBLISHABLE_KEY:'fixture',
      });
      assert.equal(denied.status,403);
    } else if (profile !== 'admin') assert.doesNotMatch(JSON.stringify(body), /exclusivo|Externo Tres|assignment|scoring_choices/);
    else assert.match(JSON.stringify(body.data.scoring_rows[4]), /assignment/);
  }
});

test('Scoring: sólo admin puede vincular una referencia vigente, nunca elegir una fila arbitraria', async t => {
  const { parseLink,scoringScope } = await import('./scoring-scope');
  const rows = [{id:'fixture',period:'2026-12',brand:'jeep',subscription_number:'001',details:{VENDEDOR:'SinResolver'}}];
  const actor = { id:'actor',role:'admin',staff_member_id:'staff' };
  let writes = 0;
  const pool = new Pool();
  t.mock.method(pool,'query',async (sql:string,args:unknown[])=>{
    if(sql.includes('insert into')) {
      assert.match(sql,/on conflict do nothing/);
      assert.equal(args[6],'SinResolver');
      writes++;
      return {rowCount:writes===1 ? 1 : 0};
    }
    if(sql.includes('select target,name from choices')) return {rows:[]};
    return {rows:[{key:JSON.parse(String(args[0]))[0].key,revision:0,manual:false,target:null}]};
  });
  const result=await scoringScope(pool,rows,actor);
  const key=result.rows?.[0].assignment?.key;
  const link=parseLink({key,revision:0,target:'gerente:00000000-0000-4000-8000-000000000001'});
  assert.ok(link);
  assert.equal(parseLink({...link,target:'admin:00000000-0000-4000-8000-000000000001'}),undefined);
  assert.equal((await scoringScope(pool,rows,{...actor,role:'supervisor'},link)).saved,false);
  assert.equal((await scoringScope(pool,[{...rows[0],subscription_number:'002'}],actor,link)).saved,false);
  const direction = {...actor,role:'direccion'};
  assert.equal((await scoringScope(pool,rows,direction,link)).saved,false);
  assert.equal((await scoringScope(pool,rows,direction,{...link,target:null})).saved,false);
  const anonymous = [{...rows[0],details:{VENDEDOR:''}}];
  assert.deepEqual((await scoringScope(pool,anonymous,direction)).rows,anonymous);
  assert.equal(writes,0);
  assert.equal((await scoringScope(pool,rows,actor,link)).saved,true);
  assert.equal((await scoringScope(pool,rows,actor,link)).saved,false);
});

test('Scoring: Auth after delayed KV read', async t => {
  t.mock.method(Pool.prototype, 'query', async () => ({ rows: [{ id: 'one', role: 'admin' }] }));
  let calls = 0;
  let auth = 'ok';
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(options.redirect, 'manual');
    assert.equal(url, 'https://auth.invalid/auth/v1/user');
    calls++;
    if (auth === 'offline') throw new Error('offline');
    if (auth === 'invalid') return Response.json({});
    if (auth === 'ok' || auth === 'changed') return Response.json({ id: auth === 'ok' ? 'one' : 'two' });
    return new Response(null, {status:Number(auth)});
  });

  for (const [outcome, expected] of [
    ['302',503], ['401',401], ['403',403], ['changed',401], ['offline',503],
    ['503',503], ['429',503], ['invalid',503], ['ok',200]
  ] as const) {
    auth = 'ok';
    calls = 0;
    const started = gate();
    const release = gate();
    const pending = worker.fetch(new Request('https://test.invalid/api/operational-data?view=scoring',
      {headers:{authorization:'Bearer fixture'}}), {
      ASSETS:{fetch:async () => new Response(null,{status:404})},
      DATABASE_URL:'postgres://mock.invalid/test', SUPABASE_URL:'https://auth.invalid',
      SUPABASE_PUBLISHABLE_KEY:'fixture',
      SCORING_SNAPSHOT_KV:{
        async get() {
          started.resolve();
          await release.promise;
          return JSON.stringify({refreshed_at:new Date().toISOString(), rows:[{id:'synthetic-row'}]});
        },
        async put() { throw new Error('unexpected write'); }
      }
    });
    await Promise.race([started.promise, pending.then(() => { throw new Error('KV not reached'); })]);
    const before = calls;
    auth = outcome;
    release.resolve();
    const response = await pending;
    assert.equal(response.status,expected,outcome);
    assert.equal(calls,before+1);
    const body = await response.json() as {data?:{scoring_rows:unknown[]}};
    if (expected === 200) assert.deepEqual(body.data?.scoring_rows,[{id:'synthetic-row'}]);
    else assert.equal(body.data,undefined);
  }
});
