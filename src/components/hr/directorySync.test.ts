import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDirectorySync, projectDirectory, type Directory, type DirectoryRow} from './directorySync';

const row = (id:string):DirectoryRow => ({
  id, full_name:'Ficción ' + id, active:true, team_id:'a', area_id:'1',
  is_coaching:false, is_freelance:false,
});
const base:Directory = {
  rows:[row('1'),row('2')], total:2, areas:[], teams:[], roles:[], managers:[], responsibles:[],
};
const filters = {status:'active', area:'', team:'', q:'', administrativeStatus:''};
test('un traslado deja el equipo anterior sin cambiar el total global ni la fuente', () => {
  const sync = createDirectorySync();
  sync.reserve([{...row('1'),team_id:'b',area_id:'2',full_name:'Otro',role_name:'Supervisor'}]);
  const view = (params: Partial<typeof filters>) => projectDirectory(base,sync.snapshot().changes,{...filters,...params})!;
  for (const params of [{team:'a'},{area:'1'},{q:'ficcion'}]) assert.equal(view(params).total,1);
  assert.equal(view({}).total,2);
  assert.equal(view({}).rows[0].role_name,'Supervisor');
  assert.equal(base.rows[0].team_id,'a');
});
test('reingreso sale del filtro inactivos y una página ajena no pierde filas', () => {
  const sync = createDirectorySync();
  sync.reserve([row('1'),row('3')]);
  const inactive = {...base,rows:base.rows.map(item=>({...item,active:false}))};
  assert.equal(projectDirectory(inactive,sync.snapshot().changes,{...filters,status:'inactive'})!.total,1);
});
test('dos escrituras fuera de orden, rechazo, respuesta obsoleta y duplicado',async t=>{
  const target = new EventTarget();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{configurable:true,value:target});
  t.after(()=>{
    if(descriptor) Object.defineProperty(globalThis,'window',descriptor);
    else Reflect.deleteProperty(globalThis,'window');
  });
  const responses = new Map<string,(value:Response)=>void>();
  const request = t.mock.method(globalThis,'fetch',(_url:string,options:RequestInit) =>
    new Promise<Response>(resolve => responses.set(JSON.parse(String(options.body)).id,resolve)));
  let events=0;
  target.addEventListener('naveplan:roster-updated',()=>events++);
  const sync=createDirectorySync();
  const unsubscribe=sync.subscribe(()=>{});
  const save=(id:string)=>sync.save({...row(id),active:false},{id},'synthetic');
  const first=save('1'),second=save('2');
  await save('1');
  assert.equal(request.mock.callCount(),2);
  assert.equal(projectDirectory(base,sync.snapshot().changes,filters)!.total,0);
  responses.get('2')!(Response.json({success:true,resource:{id:'2'}}));
  await second;
  responses.get('1')!(Response.json({success:false},{status:403}));
  await first;
  sync.acknowledge(0,[]);
  sync.acknowledge(sync.snapshot().revision,base.rows);
  assert.deepEqual(projectDirectory(base,sync.snapshot().changes,filters)!.rows.map(r=>r.id),['1']);
  assert.equal(sync.snapshot().errors.size,1);
  assert.equal(sync.pending(),false);
  await new Promise(resolve=>setTimeout(resolve,220));
  assert.equal(events,1);
  unsubscribe();
});
