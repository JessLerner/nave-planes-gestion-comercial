import React from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from '../src/context/AppContext';
import { OperationsModule } from '../src/components/operations/OperationsModule';

const root = createRoot(document.querySelector('main'));
const output = document.querySelector('output');
const pending = new Map();
let now = Date.UTC(2026, 0, 1);
Date.now = () => now;
const wait = () => new Promise(resolve => setTimeout(resolve, 100));
const visible = sx => document.querySelector('main').textContent.includes(sx);
function check(condition, label) { if (!condition) throw Error(label); }

// Intentionally ignore abort so a late success reaches the reader.
window.fetch = async (url, options) => {
  if (url !== '/api/operational-data?view=scoring') return Response.json({success:false});
  const token = options.headers.Authorization.slice(7);
  return new Promise(resolve => pending.set(token, () => resolve(Response.json({data:{
    scoring_status:'available', scoring_rows:[{id:token,subscription_number:'SX-'+token,period:'2026-01',brand:'Fiat'}]
  }}))));
};
async function show(id, role, token) {
  const user = {id,role,team_id:'team',staff_member_id:id};
  root.render(<AppProvider key={JSON.stringify([id,role])} initialUser={user}
    accessToken={token} sessionExpiresAt={now/1000+60}>
    <OperationsModule view="scoring"/>
  </AppProvider>);
  await wait();
  check(pending.has(token), 'request '+token);
}
async function run() {
  await show('one','admin','old');
  await show('one','supervisor','role');
  await show('two','supervisor','account');
  await show('two','supervisor','renewed');
  pending.get('renewed')();
  await wait();
  for (const token of ['account','role','old']) {
    pending.get(token)();
    await wait();
    check(visible('SX-renewed') && !visible('SX-'+token),'late '+token);
  }
  await show('two','supervisor','expired');
  now += 60000;
  pending.get('expired')();
  await wait();
  check(!visible('SX-') && visible('Scoring no disponible'),'expired response');
  output.textContent = 'PASS';
}
run().catch(error => output.textContent = 'FAIL '+error.message);
