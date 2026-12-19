import React from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from '../src/context/AppContext';
import { OperationsModule } from '../src/components/operations/OperationsModule';

const main = document.querySelector('main');
const root = createRoot(main);
const output = document.querySelector('output');
const user = {id:'one',role:'supervisor',team_id:'team',staff_member_id:'one'};
const expires = Math.floor(Date.now()/1000) + 3600;
const requests = [];
const wait = () => new Promise(resolve => setTimeout(resolve, 100));
const visible = value => main.textContent.includes(value);
function check(ok, label) { if (!ok) throw Error(label); }
const rows = sx => Response.json({data:{scoring_status:'available', scoring_rows:sx
  ? [{id:sx,subscription_number:sx,period:'2026-01',brand:'Fiat'}] : []}});

// Even an aborted request can still resolve in this mock.
window.fetch = async url => url === '/api/operational-data?view=scoring'
  ? new Promise(resolve => requests.push(resolve)) : Response.json({success:false});

async function show(view) {
  root.render(<AppProvider initialUser={user} accessToken="fixture" sessionExpiresAt={expires}>
    <OperationsModule view={view}/>
  </AppProvider>);
  await wait();
}

async function run() {
  for (const mode of [401,403,'forbidden','empty']) {
    await show('scoring');
    requests.shift()(rows('SX-visible'));
    await wait();
    check(visible('SX-visible'), 'initial '+mode);
    [...main.querySelectorAll('button')].find(b => b.textContent.includes('Actualizar consulta')).click();
    await wait();
    const late = requests.shift();
    check(late && visible('SX-visible'), 'refresh '+mode);
    await show('cantadas');
    await show('scoring');
    requests.shift()(mode === 'empty' ? rows(null) : mode === 'forbidden'
      ? Response.json({data:{scoring_status:'forbidden',scoring_rows:[]}})
      : new Response(null,{status:mode}));
    const cleared = () => !visible('SX-') && !visible('2026-01') &&
      visible(mode === 'empty' ? 'No hay registros para estos filtros' : 'Scoring no disponible');
    await wait();
    check(cleared(),'denial '+mode);
    late(rows('SX-late'));
    await wait();
    check(cleared(),'late '+mode);
    await show('cantadas');
  }
  output.textContent='PASS';
}
run().catch(error => output.textContent='FAIL '+error.message);
