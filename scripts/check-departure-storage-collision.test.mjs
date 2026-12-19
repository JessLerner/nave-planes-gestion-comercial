// Offline predicate regression only. PostgreSQL roles and Storage signing need integration tests.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

test('la lectura de candidatos por ID coincidente no habilita un borrador de Avisos', () => {
  const sql = readFileSync(new URL('../supabase/migrations/20261217180000_staff_departure_notice_drafts.sql', import.meta.url),'utf8');
  const rule = sql.match(/create policy departure_draft_storage_privacy on storage\.objects as restrictive\s+for select to authenticated using \(([\s\S]*?)\);/i);
  assert.ok(rule, 'Se requiere la política restrictiva de lectura');
  // Adapt PostgreSQL syntax to SQLite. Model a viewer with hierarchy access to submitted notices.
  const predicate = rule[1].replaceAll('::text','').replaceAll('public.','')
    .replaceAll('(storage.foldername(name))[1]', 'prefix')
    .replaceAll('(storage.foldername(name))[2]', 'object_id')
    .replaceAll('auth.uid()', 'viewer');
  const db = new DatabaseSync(':memory:');
  try {
    let inScope = 1;
    db.function('can_access_departure_notice', (supervisor, reporter) => inScope);
    db.exec("CREATE TABLE staff_departure_notices(id,reported_by,supervisor_staff_id,status); INSERT INTO staff_departure_notices VALUES('shared','author','team','BORRADOR')");
    const check = db.prepare(`
      WITH object(bucket_id,prefix,object_id,viewer) AS (VALUES ('rrhh-legajos',?,?,?)),
           candidate(id,proposed_by) AS (VALUES ('shared','other'))
      SELECT (candidate.id=object_id AND candidate.proposed_by=viewer) AS candidate_grant,
             (${predicate}) AS guard
      FROM object CROSS JOIN candidate`);
    const collision = check.get('departures','shared','other');
    assert.equal(collision.candidate_grant,1);
    assert.equal(collision.guard,0);
    assert.equal(check.get('departures','shared','author').guard,1);
    assert.equal(check.get('departures','missing','other').guard,0);
    assert.equal(check.get('candidates','shared','other').guard,1);
    db.exec("UPDATE staff_departure_notices SET status='PENDIENTE_REVISION'");
    assert.equal(check.get('departures','shared','other').guard,1);
    // A candidate grant cannot bypass hierarchy after submission either.
    inScope = 0;
    const outside = check.get('departures','shared','other');
    assert.equal(outside.candidate_grant,1);
    assert.equal(outside.guard,0);
    assert.equal(check.get('departures','shared','author').guard,1);
  } finally {
    db.close();
  }
});
