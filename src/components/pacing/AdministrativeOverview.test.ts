import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AdministrativeOverview } from './AdministrativeOverview';
import type { Report } from './PacingDashboard';

const report: Report = {
  teams: [],
  sellers: [],
  current_roster: [],
  sales: [{ team_id: 'equipo', seller_id: 'vendedor', brand: 'Fiat', count: 14 }],
  globalCantadas: { total: 148, withoutTeam: 134, ticket: null, priced: 0, daily: [] },
  month: '2026-12',
  today: '2026-12-31',
  periods: [],
  period: { start: '2026-11-30', end: '2026-12-30', open: false, target: null },
};
const accumulated = (html: string) => html.match(/<strong[^>]*>(\d+)<\/strong>/)?.[1];

test('Administración muestra las Cantadas sin equipo sólo en el resumen global', () => {
  const global = renderToStaticMarkup(createElement(AdministrativeOverview, { report }));
  assert.equal(accumulated(global), '148');
  assert.match(global, /134 pendientes de atribución/);

  const scoped = renderToStaticMarkup(createElement(AdministrativeOverview, { report, scoped: { target: null } }));
  assert.equal(accumulated(scoped), '14');
  assert.doesNotMatch(scoped, /pendientes de atribución/);

  const withoutGlobal = renderToStaticMarkup(createElement(AdministrativeOverview, {
    report: { ...report, globalCantadas: undefined },
  }));
  assert.equal(accumulated(withoutGlobal), '14');
  assert.doesNotMatch(withoutGlobal, /pendientes de atribución/);
});
