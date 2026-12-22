import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, basename } from 'node:path';
import { readdir } from 'node:fs/promises';

const root = resolve(import.meta.dirname, '..');
const sourceDir = resolve(root, 'supabase/migrations');
const localRoot = resolve(root, '.local-supabase');
const localSupabaseDir = resolve(localRoot, 'supabase');
const localMigrationDir = resolve(localSupabaseDir, 'migrations');
const manifestPath = resolve(root, 'supabase/local-bootstrap-manifest.json');

const dependencyNotes = {
  '20261024_001_nave_planes_schema.sql': [],
  '20261024_002_allow_unknown_roster_history.sql': ['001: teams, sellers'],
  '20261024_003_scoring_landing_zone.sql': ['001: pgcrypto extension'],
  '20261025_004_access_and_notifications.sql': ['001: profiles, teams, sellers, wage_advances, price_lists'],
  '20261025_005_staff_directory.sql': ['001: profiles, teams, sellers, app_role'],
  '20261027_006_recruitment_and_private_documents.sql': ['001: profiles, teams', '005: staff_members'],
  '20261027_007_fox_lead_snapshots.sql': ['001: sellers, teams'],
  '20261027_008_roster_management.sql': ['001: auth.users', '005: staff_members'],
  '20261027_009_expand_staff_roles.sql': ['005: staff_role'],
  '20261027_010_staff_reporting_lines.sql': ['005: staff_members'],
  '20261030_011_team_operational_visibility.sql': ['001: teams'],
  '20261030_012_reset_roster_foundation.sql': ['001/004/005/008: roster tables and current_app_role()'],
  '20261030_013_resources_rebuild_foundation.sql': ['001: teams, sellers', '005: staff_members'],
  '20261030_014_resource_normalization_rules.sql': ['013: hr_areas/hr_roles foundation'],
  '20261030_015_effective_manager_hierarchy.sql': ['013: staff role catalog and hierarchy columns'],
  '20261030_016_hr_import_staging.sql': ['013: hr_import_runs'],
  '20261030_017_hr_import_operational_roster.sql': ['013: hr_roles, teams, sellers'],
  '20261030_018_hr_import_permissions.sql': ['015: effective_manager_staff_id'],
  '20261030_019_hr_role_import_mappings.sql': ['013/017: hr_roles and areas'],
  '20261030_020_sales_operations_persistence.sql': ['001: sales_operations'],
  '20261030_021_wage_advance_review_notes.sql': ['001: wage_advances'],
  '20261030_022_manual_schema_reconciliation.sql': ['001/005/013/015/016/017/019: reconciliation of existing schema'],
  '20261030_023_backfill_supervisor_teams.sql': ['013/015/017/022: derived supervisor teams'],
  '20261031_024_staff_exit_history.sql': ['005: staff_members'],
  '20261031_025_preserve_manual_manager_override.sql': ['015: manager_assignment_source'],
  '20261031_026_vendor_manager_inheritance.sql': ['025: manual override trigger'],
  '20261031_027_fox_supervisor_context.sql': ['007/013/023: Fox mappings and roster hierarchy'],
  '20261031_028_fox_import_rpc.sql': ['007/027: Fox import tables and supervisor context'],
  '20261031_029_fox_mapping_suggestions.sql': ['007/027: fox_user_mappings and staff_members'],
  '20261031_030_reconcile_supervisor_team_projection.sql': ['013/015/017/022/023: Legajos team projection'],
  '20261031_031_rebuild_roster_projections_from_legajos.sql': ['013/015/017/022/030: Legajos-derived projections'],
  '20261031_032_legajos_atomic_roster_sync.sql': ['031: rebuild function; 025/026: manager inheritance'],
  '20261031_033_price_lists_circulars.sql': ['001/004/013/015/022: profiles, roles and teams'],
  '20261101_034_renault_upfront_stamp.sql': ['033: price_list_items'],
  '20261101_035_backfill_renault_upfront_stamp.sql': ['034: upfront_stamp_value'],
  '20261101_036_require_complete_price_list_segments.sql': ['033/034/035: price list publishing and segments'],
  '20261103_034_incorporation_requests_coaching.sql': ['032: Legajos roster projections; 006: private rrhh-legajos bucket'],
  '20261103_035_incorporation_access_hardening.sql': ['034: incorporation requests and private documents'],
  '20261103_036_staff_departure_notices.sql': ['024: staff exit history; 006: private rrhh-legajos bucket'],
  '20261103_037_incorporation_partial_drafts.sql': ['034/035: incorporation workflow and access'],
  '20261105_038_incorporation_private_drafts_and_hr_direct.sql': ['034/035/037: incorporation workflow, private storage and drafts'],
  '20261106_039_sprint5_production_reconciliation.sql': ['001 plus observed Legajos base: staff_members, profiles, hr_areas/hr_roles and current_app_role()'],
  '20261106_040_access_account_management.sql': ['001 plus observed Legajos/profile base and current_app_role(); adds the administrative account role and explicit capability grants'],
  '20261109_041_pending_access_invitation_audit.sql': ['040: access_account_audit and account-management roles'],
  '20261110_042_organizational_access_context_self.sql': ['032/040: Legajos authority, projections and explicit administrative capabilities'],
  '20261110_043_organizational_access_context_manager_scope.sql': ['042: common organizational-access contract and its restricted owner/ACL'],
  '20261118_044_organizational_access_jwt_identity.sql': ['042: organizational access owner and JWT identity'],
  '20261119_047_account_roles.sql': ['001/040: application roles'],
  '20261119_048_platform_owner.sql': ['047: Administration General and Dirección roles'],
  '20261119_049_business_role_policies.sql': ['047/048: account roles and platform owner'],
  '20261122_050_incorporation_correction_audit.sql': ['034/035/037: incorporation workflow'],
  '20261123_051_roster_review_decisions.sql': ['032/048: personnel projections and private schema'],
  '20261129180000_commercial_goal_revisions.sql': ['001/032/047/051: periods, commercial hierarchy, profile roles and private schema'],
  '20261129190000_commercial_goal_stage_closures.sql': ['commercial_goal_revisions: revisions, period and immutable history'],
};

const candidateDependencyNotes = {
  '20261222170000_legajos_skip_unchanged_projections.sql': ['032/053: staff projections and incomplete roster safeguards'],
  '20261130170000_atomic_app_control_sales.sql': ['001/045: sales operations and source synchronization'],
  '20261130170100_seller_source_alias_approvals.sql': ['005/20261130170000: staff and atomic sale receipts'],
  '20261210171500_fox_monthly_aggregates.sql': [],
  '20261210174500_presentation_drafts.sql': ['001/005: sales operations and staff members'],
  '20261211100000_presentation_sales_minute.sql': ['20261210174500: presentation drafts'],
  '20261212220000_sales_subscription_client.sql': ['001 and 20261130170000: replace subscription-only uniqueness with subscription and client'],
  '20261130_053_preserve_profiles_during_roster_batch.sql': ['032/051: Legajos projection rebuild and roster review guards'],
  '20261211235000_commercial_goals_exclude_supervision.sql': ['053 and 20261129180000: roster eligibility and goal scope'],
  '20261201190000_pacing_direction_read.sql': ['043/048: organizational access context for pacing.read'],
  '20261114_045_app_control_sales_ingestion.sql': ['001/003: operational sales and synchronization runs'],
  '20261124_051_atomic_app_control_sales.sql': ['045: source columns and row-level sync errors'],
  '20261128_052_secure_price_list_factory_values.sql': ['price lists: authorized factory values'],
  '20261129_053_price_list_partial_updates.sql': ['052: partial revisions of price lists with protected factory values'],
  '20261210_054_sheet_price_lists.sql': ['053: sheet source and snapshot on price list versions'],
  '20261211_055_price_sheet_jobs.sql': ['054: synchronization jobs for sheet price lists'],
  '20261128161215_fox_retire_partial_import_rpc.sql': ['028: legacy Fox partial import RPC'],
};
const sourceFiles = (await readdir(sourceDir))
  .filter(name => /^(\d{8}_\d{3}|\d{14})_.+\.sql$/.test(name))
  .sort((left, right) => left.localeCompare(right));

for (const name of Object.keys(dependencyNotes)) {
  if (!sourceFiles.includes(name)) throw new Error(`Falta la migración base ${name}.`);
}
for (const name of sourceFiles) {
  if (!(name in dependencyNotes) && !(name in candidateDependencyNotes)) throw new Error(`Falta la dependencia declarada para ${name}.`);
}
await rm(localRoot, { recursive: true, force: true });
await mkdir(localMigrationDir, { recursive: true });

const manifest = [];
let sequence = 0;
for (const originalName of sourceFiles) {
  const [, date, ordinal, description] = originalName.match(/^(\d{8})_(\d{3})_(.+)$/) || [];
  const nativeVersion = originalName.match(/^(\d{14})_/);
  sequence += 1;
  const localVersion = nativeVersion?.[1] ?? `${date}${String(sequence).padStart(6, '0')}`;
  const localName = nativeVersion ? originalName : `${localVersion}_${ordinal}_${description}`;
  const sourcePath = resolve(sourceDir, originalName);
  const targetPath = resolve(localMigrationDir, localName);
  const content = await readFile(sourcePath);
  await writeFile(targetPath, content);
  manifest.push({
    order: sequence,
    originalFile: `supabase/migrations/${originalName}`,
    localFile: `.local-supabase/supabase/migrations/${localName}`,
    localVersion,
    sha256: createHash('sha256').update(content).digest('hex'),
    dependencies: dependencyNotes[originalName] ?? candidateDependencyNotes[originalName],
  });
}

const sourceConfig = await readFile(resolve(root, 'supabase/config.toml'), 'utf8');
const localConfig = sourceConfig.replace(/^project_id\s*=\s*".*"$/m, 'project_id = "naveplan_local_bootstrap"');
await writeFile(resolve(localSupabaseDir, 'config.toml'), localConfig);
await cp(resolve(root, 'supabase/.gitignore'), resolve(localSupabaseDir, '.gitignore'));
await writeFile(manifestPath, `${JSON.stringify({
  generatedAt: new Date().toISOString(),
  generator: 'scripts/generate-local-supabase-migrations.mjs',
  sourceOfTruth: 'supabase/migrations',
  purpose: 'Bootstrap local only. Never use this derived tree with supabase link, db push, or remote environments.',
  migrations: manifest,
}, null, 2)}\n`);

console.log(`Generated ${manifest.length} local migrations in ${localMigrationDir}`);
console.log(`Manifest: ${manifestPath}`);
