import { presentationMinuteFields, presentationCashFields, presentationReplacementFields, presentationFieldChoices, type PresentationManualFields } from '../src/types/presentation-document-fields';
import { aggregatePresentationPayments, maxPresentationPayments, presentationReceiptKinds, type PresentationCashPayments, type PresentationPaymentLine, presentationPaymentCompany, presentationPaymentCompanyFields, presentationPaymentMethods } from '../src/types/presentation-payments';
import type { ApiRequest, ApiResponse } from './lib/http';
import { databasePool } from './lib/database';
import { externalPresentationRows, type ExternalPresentationSource, type ScopedExternalOperation } from './lib/external-presentations';
import { readScoringPresentationEvidence, type PresentationCandidate } from './lib/commercial-scoring-presentations';
import type { ScoringSnapshotStore } from './lib/scoring-snapshot';
import { getOperationalRole, verifySupabaseAccessToken } from './session';
import { argentinaDate } from '../src/utils/commercialPeriod';
import { isOperationalDate } from '../src/utils/operationalCalendar';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');
const commercialTimeZone = 'America/Argentina/Buenos_Aires';
const lockCalendar = "select pg_advisory_xact_lock(hashtext('naveplan.commercial.calendar'))";
const confirmedInPeriod = (period: string, confirmed: string) => `exists (
  select 1 from public.monthly_config p where p.id=${period}::uuid
    and ${confirmed} >= (p.start_date::timestamp at time zone '${commercialTimeZone}')
    and ${confirmed} < ((p.end_date+1)::timestamp at time zone '${commercialTimeZone}')
)`;

// ID Ventas reconciles seller_id once. Ownership follows the seller's current team.
export const eligibleSales = `
  from public.sales_operations sale
  join public.source_sync_runs run on run.id = sale.source_sync_run_id
  join public.sellers seller on seller.id = sale.seller_id and seller.active
  join public.teams team on team.id = seller.team_id and team.active and team.is_sales_team
  join public.profiles supervisor on supervisor.id = $1 and supervisor.role = 'supervisor'
    and supervisor.team_id = team.id and supervisor.staff_member_id = team.supervisor_staff_id
  where sale.source_updated_at is not null
    and not exists (select 1 from public.cantada_erasures erasure where erasure.operation_id=sale.id)
    and run.source_key = 'app_control_operaciones:id_ventas' and run.source_sheet = 'ID Ventas'
    and (run.imported_by = 'sync-app-control-sales' or (
      run.imported_by = 'nave-parte-diario' and exists (
        select 1 from public.parte_diario_submissions receipt
        where receipt.operation_id = sale.id and receipt.confirmed_at is not null
          and receipt.seller_id = seller.id and receipt.seller_staff_id = seller.staff_member_id
          and sale.external_id = 'app_control_operaciones:id_ventas:' || receipt.sale_id::text
      )
    )) and run.run_status in ('completed', 'completed_with_errors')
    and substr(sale.external_id, 1, 34) = 'app_control_operaciones:id_ventas:'
    and length(trim(substr(sale.external_id, 35))) > 0
    and not exists (select 1 from public.source_sync_errors err
      join public.source_sync_runs failed_run on failed_run.id = err.run_id
      where err.source_key = sale.external_id and failed_run.source_key = run.source_key
        and err.created_at >= sale.source_updated_at
        and (run.imported_by <> 'nave-parte-diario' or err.error_code <> 'unresolved_roster_reference'))
`;

const saleDebit = `coalesce(sale.cantada_source->'fields'->>'debit', (
  select receipt.payload->>'debitoAutomatico' from public.parte_diario_submissions receipt
  where receipt.operation_id=sale.id and receipt.confirmed_at is not null
))`;

export const listSales = `select sale.id, sale.external_id, sale.operation_date, sale.brand
  ${eligibleSales} order by sale.operation_date desc, sale.id`;
export const detailSale = `select sale.id, sale.external_id, sale.operation_date, sale.brand,
  sale.client_name, sale.model, sale.subscription_number,
  ${saleDebit} as debit,
  case
    when not exists (
      select 1 from public.staff_members staff where staff.id = seller.staff_member_id and staff.active
    ) then 'unavailable'
    else coalesce((
      select case when draft.seller_staff_member_id = seller.staff_member_id then 'linked' else 'conflict' end
      from public.presentation_drafts draft where draft.operation_id = sale.id
    ), 'available')
  end as draft_status,
  (select nullif(trim(staff.full_name), '')
    from public.presentation_drafts draft
    join public.staff_members staff on staff.id = draft.seller_staff_member_id and staff.active
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id
  ) as cash_seller_name,
  (select draft.sales_method from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id) as sales_method,
  (select draft.sales_minute_revision from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id) as sales_minute_revision,
  (select draft.sales_details from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id) as sales_details,
  exists (select 1 from public.presentation_drafts draft where draft.operation_id=sale.id
    and draft.seller_staff_member_id=seller.staff_member_id and draft.contract_front_pdf is not null) as has_contract_front,
  (select document_version from public.presentation_drafts where operation_id=sale.id and seller_staff_member_id=seller.staff_member_id) as document_version,
  (select prior_subscription from public.presentation_drafts where operation_id=sale.id and seller_staff_member_id=seller.staff_member_id) as prior_subscription,
  (select c.confirmed_at from presentation_private.effective_confirmations c where c.operation_id=sale.id) as confirmed_at
  ${eligibleSales} and sale.id = $2`;

// NOW() is STABLE and keeps this read outside Hyperdrive's query cache.
const freshDetailSale = 'select detail.*, now() as observed_at from (' + detailSale + ') detail';

const managementConfirmedScope = `
  select sale.id, coalesce(nullif(shown.fields->>'replacementClient',''), sale.client_name) as client_name,
    coalesce(nullif(shown.fields->>'replacementSubscription',''), sale.subscription_number) as subscription_number,
    coalesce(nullif(shown.fields->>'replacementBrand',''), sale.brand) as brand,
    coalesce(nullif(shown.fields->>'replacementModel',''), sale.model) as model,
    seller_staff.full_name as seller_name, confirmer.full_name as supervisor_name, event.confirmed_at,
    draft.sales_minute_revision, event.replacement_pending,
    seller.active and seller.team_id=actor.team_id and coalesce(seller_staff.active,false) as supervisor_can_open
  from (
    select operation_id, confirmed_by, confirmed_at, false as replacement_pending, null::integer as archived_version
    from presentation_private.effective_confirmations
    union all
    select history.operation_id, history.confirmed_by, history.confirmed_at, true, history.document_version
    from presentation_private.dossier_versions history
    join public.presentation_drafts current_draft on current_draft.operation_id=history.operation_id
      and current_draft.document_version=history.document_version+1
    where not exists (select 1 from presentation_private.effective_confirmations current_event where current_event.operation_id=history.operation_id)
  ) event
  join public.presentation_drafts draft on draft.operation_id=event.operation_id
  join public.sales_operations sale on sale.id=event.operation_id
  left join presentation_private.dossier_versions archived on archived.operation_id=event.operation_id and archived.document_version=event.archived_version
  cross join lateral (select case when event.replacement_pending then archived.draft->'sales_details' else draft.sales_details end->'documentFields' as fields) shown
  join public.profiles actor on actor.id=$1
  left join public.staff_members seller_staff on seller_staff.id=draft.seller_staff_member_id
  left join public.profiles confirming_profile on confirming_profile.id=event.confirmed_by
  left join public.staff_members confirmer on confirmer.id=confirming_profile.staff_member_id
  left join public.sellers seller on seller.id=sale.seller_id and seller.active
    and seller.staff_member_id=draft.seller_staff_member_id
  left join public.teams team on team.id=coalesce(sale.team_id, case when seller_staff.active and (
    select count(*)=1 and coalesce(bool_and(sale.operation_date between p.start_date and p.end_date),false)
    from public.monthly_config p
    where p.commercial_closed_at is null and (now() at time zone 'America/Argentina/Buenos_Aires')::date between p.start_date and p.end_date
  ) then seller.team_id end)
  where (actor.role::text in ('admin','direccion') or
    (actor.role::text='gerente' and team.is_sales_team and actor.staff_member_id=team.manager_staff_id)
    or (actor.role='supervisor' and sale.team_id=team.id and team.is_sales_team
      and actor.team_id=team.id and actor.staff_member_id=team.supervisor_staff_id))
    `;

export const listConfirmed = `
  ${managementConfirmedScope}
  and actor.role='supervisor' and not event.replacement_pending
  and ${confirmedInPeriod('$2', 'event.confirmed_at')}
  order by event.confirmed_at desc, sale.id`;

export const managementConfirmedSales = `
  ${managementConfirmedScope}
    and actor.role::text in ('admin','direccion','gerente')
    and ${confirmedInPeriod('$4', 'event.confirmed_at')}
    and ($2='' or strpos(lower(concat_ws(' ',sale.subscription_number,sale.client_name,sale.brand,sale.model,
      shown.fields->>'replacementSubscription',shown.fields->>'replacementClient',shown.fields->>'replacementBrand',shown.fields->>'replacementModel',
      seller_staff.full_name,confirmer.full_name)),lower($2)) > 0)
  order by event.confirmed_at desc, sale.id
  limit 51 offset $3`;

const listDrafts = `select now() as observed_at, sale.id, sale.client_name, sale.operation_date, sale.brand
  ${eligibleSales} and exists (select 1 from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id)
  and not exists (select 1 from presentation_private.effective_confirmations c where c.operation_id=sale.id)
  order by sale.operation_date desc, sale.id`;

const operationIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isOperationId(value: unknown): value is string {
  return typeof value === 'string' && operationIdPattern.test(value);
}

const activeCommercialPeriod = (date: string) => `p.commercial_closed_at is null and ${date} between p.start_date and p.end_date`;

const closedPresentation = `select exists (
  select 1 from presentation_private.effective_confirmations confirmation
  join public.monthly_config p on (confirmation.confirmed_at at time zone '${commercialTimeZone}')::date between p.start_date and p.end_date
  where confirmation.operation_id=$1 and (p.commercial_closed_at is not null
    or p.end_date < (clock_timestamp() at time zone '${commercialTimeZone}')::date)
) as closed`;

function externalPresentationDate(value: string | null) {
  if (!value) return null;
  if (isOperationalDate(value)) return value;
  if (!/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime()) ? null : argentinaDate(timestamp);
}

const draftCandidate = `
  with candidate as (
    select sale.id, seller.staff_member_id, supervisor.id as actor_id, ${saleDebit} as debit
    ${eligibleSales} and sale.id = $2 and exists (
      select 1 from public.staff_members staff
      where staff.id = seller.staff_member_id and staff.active for share
    ) for share of sale, seller, team, supervisor
  )
`;

const linkDraft = `
  ${draftCandidate}, linked as (
    insert into public.presentation_drafts as existing (operation_id, seller_staff_member_id, created_by)
    select id, staff_member_id, actor_id from candidate
    on conflict (operation_id) do update set operation_id = excluded.operation_id
      where existing.seller_staff_member_id = excluded.seller_staff_member_id
    returning operation_id, seller_staff_member_id, created_at, sales_method, sales_minute_revision, sales_details
  )
  select linked.*, nullif(trim(staff.full_name), '') as cash_seller_name
  from candidate left join linked on linked.operation_id = candidate.id
  left join public.staff_members staff on staff.id = linked.seller_staff_member_id
`;

const updateMinute = `
  ${draftCandidate}, target as (
    select draft.operation_id from candidate
    join public.presentation_drafts draft on draft.operation_id = candidate.id
      and draft.seller_staff_member_id = candidate.staff_member_id
  ), saved as (
    update public.presentation_drafts draft
    set sales_method = $3, sales_details = draft.sales_details || coalesce($5::jsonb, '{}'::jsonb), sales_minute_revision = draft.sales_minute_revision + 1
    from target where draft.operation_id = target.operation_id and draft.sales_minute_revision = $4
      and not exists (select 1 from presentation_private.effective_confirmations c where c.operation_id=draft.operation_id)
    returning draft.sales_method, draft.sales_minute_revision, draft.sales_details
  ), cleared as (
    delete from public.presentation_draft_documents doc using target, saved
    where $6::boolean and doc.operation_id=target.operation_id and doc.kind=any($7::text[])
    returning doc.kind
  )
  select saved.*, exists(select 1 from cleared) as receipts_cleared from target left join saved on true
`;

function parseSalesDetails(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const keys = ['alternatePhone', 'contractPlan', 'groupOrder', 'bonus', 'paymentMethod'];
  const identityKeys = ['contractHolder', 'contractNumber'];
  if (!Object.keys(input).every(key => [...keys, ...identityKeys, 'cashPayments', 'documentFields', 'contractManual'].includes(key)) ||
      !keys.every(key => typeof input[key] === 'string') ||
      identityKeys.some(key => input[key] !== undefined && typeof input[key] !== 'string')) return null;
  const contractHolder = String(input.contractHolder ?? '').trim();
  const contractNumber = String(input.contractNumber ?? '').trim();
  if (contractHolder.length > 120 || contractNumber.length > 48) return null;
  const contractManual = input.contractManual;
  if (contractManual !== undefined && (!Array.isArray(contractManual) ||
      contractManual.length > identityKeys.length || new Set(contractManual).size !== contractManual.length ||
      !contractManual.every(key => identityKeys.includes(key)))) return null;
  const alternatePhone = String(input.alternatePhone).trim();
  const contractPlan = String(input.contractPlan);
  const groupOrder = String(input.groupOrder).trim();
  const bonus = String(input.bonus);
  const paymentMethod = String(input.paymentMethod);
  if (alternatePhone.length > 40 || groupOrder.length > 40 ||
      !['', 'subite', 'reencauce', 'volver_ahorro', 'no_aplica'].includes(contractPlan) ||
      !['', 'efectivo', 'otro', 'lapos', 'transferencia', 'mercado_pago', 'multiple'].includes(paymentMethod) ||
      !['', 'chequera', 'patentamiento_8', 'sin_bonificaciones'].includes(bonus) ||
      ((!contractPlan || contractPlan === 'no_aplica') && groupOrder)) return null;
  const cashPayments = input.cashPayments === undefined ? undefined : parseCashPayments(input.cashPayments);
  if (cashPayments === false) return null;
  let documentFields: PresentationManualFields | undefined;
  if (input.documentFields !== undefined) {
    if (!input.documentFields || typeof input.documentFields !== 'object' || Array.isArray(input.documentFields)) return null;
    const allowed = { ...presentationMinuteFields, ...presentationCashFields, ...presentationReplacementFields };
    const entries = Object.entries(input.documentFields);
    if (entries.some(([key, value]) => !Object.hasOwn(allowed, key) || typeof value !== 'string' ||
        value.length > 160 || /[\x00-\x1f\x7f]/.test(value) ||
        (value.trim() && presentationFieldChoices[key] && !presentationFieldChoices[key].includes(value.trim())))) return null;
    documentFields = Object.fromEntries(entries.map(([key, value]) => [key, (value as string).trim()]));
  }
  return { alternatePhone, contractPlan, groupOrder, bonus, paymentMethod, contractHolder, contractNumber, cashPayments, documentFields, contractManual };
}

export function parseCashPayments(value: unknown): PresentationCashPayments | null | false {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const input = value as { amounts?: unknown; reviewedTotal?: unknown; mercadoPagoFunding?: unknown; lines?: unknown };
  if (!Object.keys(input).every(key => ['amounts', 'reviewedTotal', 'mercadoPagoFunding', 'lines'].includes(key)) ||
      !Array.isArray(input.amounts) || input.amounts.length !== 4 ||
      !input.amounts.every(amount => amount === null || (Number.isSafeInteger(amount) && amount > 0)) ||
      typeof input.reviewedTotal !== 'number' || !Number.isSafeInteger(input.reviewedTotal) || input.reviewedTotal <= 0 ||
      input.amounts.reduce<number>((total, amount) => total + (amount ?? 0), 0) !== input.reviewedTotal) return false;
  const { lines } = input;
  if (lines !== undefined && (!Array.isArray(lines) || lines.length < 2 || lines.length > maxPresentationPayments ||
      !lines.every(line => line && typeof line === 'object' && Object.keys(line).length === 2 &&
        presentationPaymentMethods.includes(line.method) && Number.isSafeInteger(line.amount) && line.amount > 0) ||
      aggregatePresentationPayments(lines).some((amount, index) => amount !== (input.amounts as unknown[])[index]))) return false;
  const funding = input.mercadoPagoFunding;
  if (funding !== undefined && (!input.amounts[3] || (funding !== 'card' && funding !== 'without_card'))) return false;
  return { amounts: input.amounts as Array<number | null>, reviewedTotal: input.reviewedTotal, lines: lines as PresentationPaymentLine[] | undefined, mercadoPagoFunding: funding === 'card' || funding === 'without_card' ? funding : undefined };
}

export function createExternalPresentationSource(store: ScoringSnapshotStore): ExternalPresentationSource {
  return async actorId => {
    const { rows: [profile] } = await pool.query<{ staff_member_id: string | null }>(
      "select staff_member_id from public.profiles where id=$1 and role='supervisor' and now() is not null", [actorId],
    );
    if (!profile?.staff_member_id) return null;
    const candidateById = new Map<string, PresentationCandidate>();
    const result = await readScoringPresentationEvidence(pool, store, {
      id: actorId, role: 'supervisor', staff_member_id: profile.staff_member_id,
    }, async () => {
      const { rows } = await pool.query<PresentationCandidate>(
        `select sale.id as "operationId", team.id as "teamId", sale.brand,
          sale.subscription_number as sx, sale.model,
          (select c.confirmed_at::text from presentation_private.effective_confirmations c
            where c.operation_id=sale.id) as "internalConfirmedAt"
        ${eligibleSales} and now() is not null`, [actorId],
      );
      for (const row of rows) candidateById.set(row.operationId, row);
      return rows;
    });
    if (result.status !== 'available') return null;
    return result.links.flatMap(link => {
      const candidate = candidateById.get(link.operationId);
      if (!candidate?.brand || !candidate.sx || link.internalConfirmedAt) return [];
      return [{
        operationId: link.operationId, brand: candidate.brand, subscription: candidate.sx,
        scoringStatus: link.observedState, externalPresentedAt: link.externalPresentedAt,
        internalConfirmedAt: link.internalConfirmedAt,
      }];
    });
  };
}

export default async function handler(req: ApiRequest, res: ApiResponse, externalSource?: ExternalPresentationSource) {
  if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'PATCH') return res.status(405).json({ success: false });
  const actor = await verifySupabaseAccessToken(req);
  if (!actor) return res.status(401).json({ success: false });
  const role = await getOperationalRole(actor.id);
  const period = req.query?.period;
  if (req.method === 'GET' && req.query?.view === 'management-confirmed') {
    if (role !== 'admin' && role !== 'direccion' && role !== 'gerente') return res.status(403).json({ success: false });
    if (!isOperationId(period)) return res.status(400).json({ success: false, message: 'Seleccioná un período comercial.' });
    const search = req.query?.q ?? '';
    const rawPage = req.query?.page ?? '0';
    if (typeof search !== 'string' || search.length > 100 || typeof rawPage !== 'string' || !/^\d{1,4}$/.test(rawPage)) {
      return res.status(400).json({ success: false, message: 'Búsqueda inválida.' });
    }
    const result = await pool.query(managementConfirmedSales, [actor.id, search.trim(), Number(rawPage) * 50, period]);
    return res.status(200).json({ success: true, data: { rows: result.rows.slice(0, 50), more: result.rows.length > 50, canReturn: role === 'admin' } });
  }
  if (role !== 'supervisor') return res.status(403).json({ success: false });
  const externalListing = req.method === 'GET' && req.query?.view === 'external';
  const confirmationListing = req.method === 'GET' && req.query?.view === 'confirmed' && req.query?.id === undefined;
  if ((externalListing || confirmationListing) && !isOperationId(period)) {
    return res.status(400).json({ success: false, message: 'Seleccioná un período comercial.' });
  }
  if (req.method === 'POST' && req.query?.view === 'external-replacement') return res.status(403).json({ success: false });
  if (externalListing && !externalSource) return res.status(200).json({ success: true, data: null });
  const linking = req.method === 'POST';
  const saving = req.method === 'PATCH';
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body as Record<string, unknown> : {};
  const id = linking || saving ? body.operationId : req.query?.id;
  if ((linking || saving || id !== undefined) && (typeof id !== 'string' || !operationIdPattern.test(id))) {
    return res.status(400).json({ success: false });
  }
  const { salesMethod, revision } = body;
  const details = body.salesDetails === undefined ? undefined : parseSalesDetails(body.salesDetails);
  if ((linking && Object.keys(body).length !== 1) || (saving && (
    Object.keys(body).length !== (details === undefined ? 3 : 4) || details === null ||
    typeof salesMethod !== 'string' || !['telefonica', 'presencial', 'hogar'].includes(salesMethod) ||
    typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0 || revision > 2147483646
  ))) return res.status(400).json({ success: false });
  try {
    if (externalListing && externalSource) {
      const { rows: [dates] } = await pool.query<{ start: string; end: string }>(
        'select start_date::text as start,end_date::text as end from public.monthly_config where id=$1', [period]);
      if (!dates) return res.status(404).json({ success: false, message: 'El período comercial ya no está disponible.' });
      const evidence = await externalSource(actor.id);
      if (!evidence) return res.status(200).json({ success: true, data: null });
      const ids = [...new Set(evidence.map(link => link.operationId))].filter(operationId => operationIdPattern.test(operationId));
      const { rows } = await pool.query<ScopedExternalOperation>(
        freshDetailSale.replace('sale.id = $2', 'sale.id = any($2::uuid[])'), [actor.id, ids]);
      const external = externalPresentationRows(evidence, rows);
      return res.status(200).json({ success: true, data: external.flatMap(row => {
        const date = externalPresentationDate(row.external_presented_at);
        if (date && (date < dates.start || date > dates.end)) return [];
        return [{ ...row, external_presented_at: date }];
      }) });
    }
    if (saving) {
      let clearReceipts = false;
      if (details?.cashPayments !== undefined) {
        const { rows: [prior] } = await pool.query(
          'select detail.sales_details, detail.document_version, array(select doc.kind from public.presentation_draft_documents doc where doc.operation_id=detail.id) as document_kinds from (' + freshDetailSale + ') detail',
          [actor.id, id],
        );
        const former = parseCashPayments(prior?.sales_details?.cashPayments);
        if (former && prior.document_kinds.some((kind: string) => presentationReceiptKinds.includes(kind))) {
          const next = details.cashPayments && details.cashPayments.lines;
          const changedMethods = former.lines ? !next || former.lines.some((line, index) => line.method !== next[index]?.method)
            : Boolean(next) || prior.sales_details?.paymentMethod !== details.paymentMethod;
          if (changedMethods && prior.document_version > 0) clearReceipts = true;
          else if (changedMethods && former.lines) {
            return res.status(422).json({ success: false, message: 'Conservá el orden y los medios de pago de los comprobantes guardados.' });
          }
        }
      }
      const { rows: [minute] } = await pool.query(updateMinute, [actor.id, id, salesMethod, revision, details ? JSON.stringify(details) : null, clearReceipts, presentationReceiptKinds]);
      if (!minute) return res.status(404).json({ success: false });
      if (minute.sales_minute_revision === null) return res.status(409).json({ success: false });
      return res.status(200).json({ success: true, data: minute });
    }
    if (linking) {
      const { rows: [draft] } = await pool.query(linkDraft, [actor.id, id]);
      if (!draft) return res.status(404).json({ success: false });
      if (!draft.operation_id) return res.status(409).json({ success: false, message: 'El Legajo del vínculo existente requiere revisión.' });
      return res.status(200).json({ success: true, data: draft });
    }
    const result = id ? await pool.query(freshDetailSale, [actor.id, id]) : confirmationListing
      ? await pool.query(listConfirmed, [actor.id, period])
      : await pool.query(req.query?.view === 'drafts' ? listDrafts : listSales, [actor.id]);
    if (id && !result.rows.length) return res.status(404).json({ success: false });
    if (!id) return res.status(200).json({ success: true, data: result.rows });
    const { observed_at: _observedAt, ...data } = result.rows[0];
    return res.status(200).json({ success: true, data });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== '42703' && code !== '42P01') throw error;
    return res.status(503).json({ success: false, message: 'La integración de ID Ventas aún no está disponible.' });
  }
}


export async function contractFront(request: Request): Promise<Response> {
  const headers = { 'Cache-Control': 'private, no-store' };
  const reject = (status: number, message: string) => Response.json({ message }, { status, headers });
  const actor = await verifySupabaseAccessToken({ headers: { authorization: request.headers.get('authorization') ?? '' } });
  if (!actor) return reject(401, 'Tu sesión venció.');
  if (await getOperationalRole(actor.id) !== 'supervisor') return reject(403, 'Sin permiso.');
  const id = new URL(request.url).searchParams.get('id');
  if (!id || !operationIdPattern.test(id)) return reject(400, 'Venta inválida.');
  if (request.method === 'GET') {
    const { rows: [draft] } = await pool.query(
      `${draftCandidate}
       select draft.contract_front_pdf, now() as observed_at from candidate
       join public.presentation_drafts draft on draft.operation_id=candidate.id
         and draft.seller_staff_member_id=candidate.staff_member_id`,
      [actor.id, id]);
    if (!draft?.contract_front_pdf) return reject(404, 'El frente no está disponible.');
    return new Response(new Uint8Array(draft.contract_front_pdf), { headers: {
      ...headers, 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="frente-contrato.pdf"',
      'X-Content-Type-Options': 'nosniff',
    } });
  }
  if (request.method !== 'PUT') return reject(405, 'Método inválido.');
  const expected = request.headers.get('If-Match');
  if (!expected || !/^"\d{1,10}"$/.test(expected) || Number(expected.slice(1,-1)) > 2147483646) {
    return reject(400, 'Revisión inválida.');
  }
  const { rows: [sale] } = await pool.query(freshDetailSale, [actor.id, id]);
  if (sale?.draft_status !== 'linked') return reject(404, 'El borrador no está disponible.');
  const revision = Number(expected.slice(1,-1));
  if (sale.sales_minute_revision !== revision) return reject(409, 'El borrador cambió. Volvé a abrirlo.');
  const limit = 15 * 1024 * 1024;
  if (request.headers.get('Content-Type') !== 'application/pdf' || !request.body) return reject(415, 'Seleccioná un PDF.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        return reject(413, 'El PDF supera 15 MB.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  let front: Uint8Array;
  try {
    const { PDFDocument, PDFName } = await import('pdf-lib');
    const source = await PDFDocument.load(Buffer.concat(chunks), { updateMetadata: false });
    const document = await PDFDocument.create();
    source.getPage(0).node.delete(PDFName.of('Annots'));
    const [page] = await document.copyPages(source, [0]);
    document.addPage(page);
    front = await document.save();
  } catch {
    return reject(422, 'El PDF está protegido o su primera página no pudo leerse.');
  }
  if (front.byteLength > 4 * 1024 * 1024) return reject(413, 'El frente supera 4 MB.');
  const result = await pool.query(`
    ${draftCandidate}
    update public.presentation_drafts draft
    set contract_front_pdf=$3, sales_minute_revision=draft.sales_minute_revision+1
    from candidate where draft.operation_id=candidate.id and draft.seller_staff_member_id=candidate.staff_member_id
      and draft.sales_minute_revision=$4
      and not exists (select 1 from presentation_private.effective_confirmations c where c.operation_id=draft.operation_id)
    returning draft.sales_minute_revision
  `, [actor.id, id, Buffer.from(front), revision]);
  return result.rowCount
    ? Response.json({ revision: result.rows[0].sales_minute_revision }, { headers })
    : reject(409, 'El borrador cambió. Volvé a abrirlo.');
}


const requiredDocuments = ['dni_front', 'dni_back', 'secured_delivery', 'email_confirmation'];
const documentKinds = new Set([...requiredDocuments, ...presentationReceiptKinds, 'debit_authorization', 'payment_card', 'debit_holder_front', 'debit_holder_back',
  'debit_payment_proof', 'used_car_registration', 'cash_holder_front', 'cash_holder_back']);
const documentExtensions: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };

export async function presentationDocument(request: Request): Promise<Response> {
  const headers = { 'Cache-Control': 'private, no-store' };
  const reply = (status: number, body: object) => Response.json(body, { status, headers });
  if (!['GET', 'PUT'].includes(request.method)) return reply(405, { message: 'Método inválido.' });
  const actor = await verifySupabaseAccessToken({ headers: { authorization: request.headers.get('authorization') ?? '' } });
  if (!actor) return reply(401, { message: 'Tu sesión venció.' });
  if (await getOperationalRole(actor.id) !== 'supervisor') return reply(403, { message: 'Sin permiso.' });
  const url = new URL(request.url);
  const id = url.searchParams.get('id');
  const kind = url.searchParams.get('kind');
  if (!id || !operationIdPattern.test(id) || (kind !== null && !documentKinds.has(kind))) {
    return reply(400, { message: 'Venta o tipo de documento inválido.' });
  }
  if (request.method === 'GET') {
    const { rows: [sale] } = await pool.query(freshDetailSale, [actor.id, id]);
    if (sale?.draft_status !== 'linked') return reply(404, { message: 'Borrador fuera de alcance.' });
    const result = await pool.query(`${draftCandidate}
      select doc.kind, doc.content_type, case when $3::text is not null then doc.content end content, now() as observed_at
      from candidate join public.presentation_drafts draft on draft.operation_id=candidate.id
        and draft.seller_staff_member_id=candidate.staff_member_id
      join public.presentation_draft_documents doc on doc.operation_id=draft.operation_id
      where ($3::text is null or doc.kind=$3)`, [actor.id, id, kind]);
    if (kind === null) return reply(200, { kinds: result.rows.map(row => row.kind) });
    const file = result.rows[0];
    if (!file) return reply(404, { message: 'No hay un adjunto guardado.' });
    return new Response(new Uint8Array(file.content), { headers: {
      ...headers, 'Content-Type': file.content_type, 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'attachment; filename="' + kind + '.' + documentExtensions[file.content_type] + '"',
    } });
  }
  const expected = request.headers.get('If-Match') ?? '';
  if (!kind || !/^"\d{1,10}"$/.test(expected) || Number(expected.slice(1, -1)) > 2147483646) {
    return reply(400, { message: 'Tipo de adjunto o revisión inválidos.' });
  }
  const revision = Number(expected.slice(1, -1));
  const mime = request.headers.get('Content-Type') ?? '';
  if (!Object.hasOwn(documentExtensions, mime) || !request.body) return reply(415, { message: 'Usá PDF, JPG o PNG.' });
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 4 * 1024 * 1024) {
        await reader.cancel();
        return reply(413, { message: 'El adjunto supera 4 MB.' });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const content = Buffer.concat(chunks);
  const signatures: Record<string, string> = { 'application/pdf': '255044462d', 'image/jpeg': 'ffd8ff', 'image/png': '89504e470d0a1a0a' };
  if (!content.subarray(0, 8).toString('hex').startsWith(signatures[mime])) {
    return reply(415, { message: 'El contenido no coincide con el tipo de archivo.' });
  }
  if (mime === 'application/pdf') {
    const { loadDossierPdf, dossierPdfError, UnreadableDossierPdf } = await import('./lib/presentation-dossiers');
    try { await loadDossierPdf(content); }
    catch (error) {
      if (!(error instanceof UnreadableDossierPdf)) throw error;
      if (error.reason !== 'protected' || !presentationReceiptKinds.includes(kind)) {
        return reply(422, { message: dossierPdfError('Adjunto', error) });
      }
    }
  }
  const result = await pool.query(`${draftCandidate}, target as (
    select draft.operation_id
    from candidate join public.presentation_drafts draft on draft.operation_id=candidate.id
      and draft.seller_staff_member_id=candidate.staff_member_id
    for update of draft
  ), revised as (
    update public.presentation_drafts draft set sales_minute_revision=draft.sales_minute_revision+1
    from target where draft.operation_id=target.operation_id and draft.sales_minute_revision=$3
      and not exists(select 1 from presentation_private.effective_confirmations c where c.operation_id=draft.operation_id)
    returning draft.operation_id, draft.sales_minute_revision
  ), saved as (
    insert into public.presentation_draft_documents(operation_id,kind,content_type,content)
    select operation_id,$4,$5,$6 from revised
    on conflict(operation_id,kind) do update set content_type=excluded.content_type,content=excluded.content
    returning operation_id
  ) select revised.sales_minute_revision,
    exists(select 1 from presentation_private.effective_confirmations c where c.operation_id=target.operation_id) as confirmed
  from target left join (revised join saved using(operation_id)) using(operation_id)`, [actor.id, id, revision, kind, mime, content]);
  const row = result.rows[0];
  if (!row) return reply(404, { message: 'Borrador fuera de alcance.' });
  if (row.sales_minute_revision !== null) return reply(200, { revision: row.sales_minute_revision });
  return row.confirmed
    ? reply(409, { message: 'La presentación ya fue confirmada.' })
    : reply(409, { message: 'La revisión del borrador cambió.' });
}


export async function confirmPresentation(request: Request): Promise<Response> {
  const headers = { 'Cache-Control': 'private, no-store' };
  const reply = (status: number, body: object) => Response.json(body, { status, headers });
  if (request.method !== 'POST') return reply(405, { message: 'Método inválido.' });
  const actor = await verifySupabaseAccessToken({ headers: { authorization: request.headers.get('authorization') ?? '' } });
  if (!actor) return reply(401, { message: 'Tu sesión venció.' });
  if (await getOperationalRole(actor.id) !== 'supervisor') return reply(403, { message: 'Sin permiso.' });
  const body = await request.json().catch(() => null) as { operationId?: unknown; revision?: unknown } | null;
  if (typeof body?.operationId !== 'string' || !operationIdPattern.test(body.operationId) ||
      typeof body.revision !== 'number' || !Number.isInteger(body.revision) || body.revision < 0 || body.revision > 2147483646) {
    return reply(400, { message: 'Venta o revisión inválida.' });
  }

  const db = await pool.connect();
  try {
    await db.query('begin');
    const { rows: [draft] } = await db.query(`${draftCandidate}
      select draft.sales_minute_revision, draft.sales_method, draft.sales_details,
        draft.contract_front_pdf is not null as has_front, candidate.debit, draft.document_version
      from candidate join public.presentation_drafts draft on draft.operation_id=candidate.id
        and draft.seller_staff_member_id=candidate.staff_member_id
      for update of draft`, [actor.id, body.operationId]);
    if (!draft) return reply(404, { message: 'Borrador fuera de alcance.' });
    const { rows: [prior] } = await db.query(
      'select confirmed_at, draft_revision, now() as observed_at from presentation_private.effective_confirmations where operation_id=$1', [body.operationId]);
    if (prior) return prior.draft_revision === body.revision
      ? reply(200, { confirmedAt: prior.confirmed_at })
      : reply(409, { message: 'Esta presentación ya fue confirmada.' });
    if (draft.sales_minute_revision !== body.revision) return reply(409, { message: 'El borrador cambió.' });
    if (!draft.sales_method || !draft.has_front) return reply(422, { message: 'Completá la forma de venta y el frente del contrato.' });
    const { rows: documents } = await db.query(
      'select kind, now() as observed_at from public.presentation_draft_documents where operation_id=$1', [body.operationId]);
    const uploaded = new Set(documents.map(document => document.kind));
    const debit = String(draft.debit ?? '').trim().toLowerCase().normalize('NFD').replace(/\p{Mark}/gu, '');
    const payment = draft.sales_details?.paymentMethod;
    if (!['si', 'no'].includes(debit) || !['efectivo', 'otro', 'lapos', 'transferencia', 'mercado_pago', 'multiple'].includes(payment)) {
      return reply(422, { message: 'Falta confirmar el medio de pago o la adhesión al débito.' });
    }
    const details = draft.sales_details;
    if (draft.document_version > 0) {
      if (!details?.documentFields?.replacementSubscription?.trim()) return reply(422, { message: 'Completá la SX de la nueva versión documental.' });
      const transfer = details.documentFields.cashTransferAmount?.trim();
      if (transfer && !/^\d{1,11}(?:[.,]\d{1,2})?$/.test(transfer)) return reply(422, { message: 'Revisá el importe acreditado del traspaso de cash.' });
    }
    const cash = parseCashPayments(details?.cashPayments);
    const fields = details?.documentFields;
    if (!details?.contractHolder || !details?.contractNumber || !cash ||
        !['Sí', 'No'].includes(fields?.usedCar) || !['Sí', 'No'].includes(fields?.paymentHolderDiffers) ||
        (cash.amounts[3] && !cash.mercadoPagoFunding)) {
      return reply(422, { message: 'Revisá titular y contrato, importes de Caja, titular del medio de pago y entrega de usado antes de confirmar.' });
    }
    if (debit === 'si' && !['Sí', 'No'].includes(fields.debitHolderDiffers)) {
      return reply(422, { message: 'Indicá si el titular del débito automático difiere del titular del contrato.' });
    }
    if ((payment === 'multiple') !== Boolean(cash.lines)) return reply(422, { message: 'Revisá los medios e importes de todos los comprobantes de pago.' });
    const paymentIndex = ['lapos', 'efectivo', 'transferencia', 'mercado_pago'].indexOf(payment);
    if (paymentIndex >= 0 && cash.amounts.some((amount, index) => Boolean(amount) !== (index === paymentIndex))) {
      return reply(422, { message: 'El importe debe corresponder al medio de pago seleccionado.' });
    }
    const { cashRequiredDocuments, debitRequiredDocuments } = await import('./presentation-pdf-download');
    const required = [...requiredDocuments,
      ...debitRequiredDocuments(debit, fields.debitHolderDiffers),
      ...(fields.usedCar === 'Sí' ? ['used_car_registration'] : []),
      ...cashRequiredDocuments(cash.amounts, cash.mercadoPagoFunding, fields.paymentHolderDiffers === 'Sí', cash.lines)];
    const missing = required.filter(kind => !uploaded.has(kind));
    if (missing.length) return reply(422, { message: 'Falta documentación obligatoria.', missing });
    const { rows: [original] } = await db.query(
      'select 1 from public.presentation_confirmations where operation_id=$1', [body.operationId]);
    await db.query(lockCalendar);
    const activeAt = `with event_time as (select clock_timestamp() as event_at), eligible as (
      select event_at from event_time where 1 = (select count(*) from public.monthly_config p
        where ${activeCommercialPeriod(`(event_at at time zone '${commercialTimeZone}')::date`)})
    )`;
    const { rows: [event] } = await db.query(original
      ? `${activeAt}
         insert into presentation_private.confirmation_transitions(operation_id,actor_id,draft_revision,state,occurred_at)
         select $1,$2,$3,'confirmed',event_at from eligible returning occurred_at as confirmed_at`
      : `${activeAt}
         insert into public.presentation_confirmations(operation_id,confirmed_by,draft_revision,confirmed_at)
         select $1,$2,$3,event_at from eligible returning confirmed_at`,
      [body.operationId, actor.id, body.revision]);
    if (!event) return reply(409, { message: 'No hay un período comercial vigente para confirmar la presentación.' });
    await db.query('update public.presentation_drafts set sales_minute_revision=sales_minute_revision+1 where operation_id=$1', [body.operationId]);
    await db.query('commit');
    return reply(200, { confirmedAt: event.confirmed_at });
  } finally {
    await db.query('rollback').catch(() => undefined);
    db.release();
  }
}


export async function returnPresentationToDraft(request: Request): Promise<Response> {
  const reply = (status: number, body: object) =>
    Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
  if (request.method !== 'POST') return reply(405, { message: 'Método inválido.' });
  const actor = await verifySupabaseAccessToken({ headers: { authorization: request.headers.get('authorization') ?? '' } });
  if (!actor) return reply(401, { message: 'Tu sesión venció.' });
  if (await getOperationalRole(actor.id) !== 'admin') return reply(403, { message: 'Esta acción requiere Administración General.' });
  const body = await request.json().catch(() => null) as { operationId?: unknown; revision?: unknown } | null;
  if (typeof body?.operationId !== 'string' || !operationIdPattern.test(body.operationId) ||
      typeof body.revision !== 'number' || !Number.isInteger(body.revision) || body.revision < 0 || body.revision > 2147483646) {
    return reply(400, { message: 'Venta o revisión inválida.' });
  }

  const db = await pool.connect();
  try {
    await db.query('begin');
    const { rows: [draft] } = await db.query(`
      select draft.sales_minute_revision
      from public.presentation_drafts draft
      join public.presentation_confirmations original on original.operation_id=draft.operation_id
      join public.profiles actor on actor.id=$1 and actor.role='admin'
      where draft.operation_id=$2
      for update of draft for share of actor
    `, [actor.id, body.operationId]);
    if (!draft) return reply(404, { message: 'Presentación fuera de alcance.' });
    const { rows: [latest] } = await db.query(`
      select state, draft_revision
      from presentation_private.confirmation_transitions where operation_id=$1
      order by draft_revision desc limit 1
    `, [body.operationId]);
    if (latest?.state === 'returned') {
      return latest.draft_revision === body.revision
        ? reply(200, { success: true })
        : reply(409, { message: 'La operación ya volvió a Cantadas. Actualizá el listado.' });
    }
    if (draft.sales_minute_revision !== body.revision) return reply(409, { message: 'La operación cambió. Actualizá el listado.' });
    const { rows: [emitted] } = await db.query(
      'select 1 from presentation_private.issued_dossiers where operation_id=$1 limit 1', [body.operationId],
    );
    if (emitted) return reply(409, { message: 'Ya hay un PDF emitido. Esta presentación requiere una rectificación documental.' });
    await db.query(lockCalendar);
    const { rows: [period] } = await db.query<{ closed: boolean }>(closedPresentation, [body.operationId]);
    if (period?.closed) return reply(409, { message: 'La confirmación pertenece a un período comercial cerrado.' });
    await db.query(`
      insert into presentation_private.confirmation_transitions(operation_id,draft_revision,state,actor_id)
      values($1,$2,'returned',$3)
    `, [body.operationId, body.revision, actor.id]);
    await db.query('update public.presentation_drafts set sales_minute_revision=sales_minute_revision+1 where operation_id=$1', [body.operationId]);
    await db.query('commit');
    return reply(200, { success: true });
  } finally {
    await db.query('rollback').catch(() => undefined);
    db.release();
  }
}

export async function startPresentationReplacement(request: Request): Promise<Response> {
  const reply = (status: number, body: object) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
  if (request.method !== 'POST') return reply(405, { message: 'Método inválido.' });
  const actor = await verifySupabaseAccessToken({ headers: { authorization: request.headers.get('authorization') ?? '' } });
  if (!actor) return reply(401, { message: 'Tu sesión venció.' });
  if (await getOperationalRole(actor.id) !== 'supervisor') return reply(403, { message: 'Esta acción requiere Supervisión.' });
  const body = await request.json().catch(() => null) as { operationId?: unknown; revision?: unknown } | null;
  if (typeof body?.operationId !== 'string' || !operationIdPattern.test(body.operationId) ||
      typeof body.revision !== 'number' || !Number.isInteger(body.revision) || body.revision < 0 || body.revision >= 2147483646) {
    return reply(400, { message: 'Venta o revisión inválida.' });
  }
  const id = body.operationId;
  const db = await pool.connect();
  try {
    await db.query('begin');
    const { rows: [draft] } = await db.query(`${draftCandidate}
      select draft.document_version, draft.sales_minute_revision, draft.sales_details,
        sale.subscription_number, sale.brand, sale.client_name, sale.model
      from candidate join public.presentation_drafts draft on draft.operation_id=candidate.id
        and draft.seller_staff_member_id=candidate.staff_member_id
      join public.sales_operations sale on sale.id=candidate.id for update of draft`, [actor.id, id]);
    if (!draft) return reply(404, { message: 'Presentación fuera de alcance.' });
    if (draft.sales_minute_revision !== body.revision) return reply(409, { message: 'Cambió la revisión. Actualizá Presentaciones.' });
    const { rows: [prior] } = await db.query(
      'select confirmed_by, confirmed_at, now() as observed_at from presentation_private.effective_confirmations where operation_id=$1', [id]);
    if (!prior) return reply(409, { message: 'La operación no tiene una presentación vigente para reemplazar.' });
    await db.query(lockCalendar);
    const { rows: [period] } = await db.query<{ closed: boolean }>(closedPresentation, [id]);
    if (period?.closed) return reply(409, { message: 'La confirmación pertenece a un período comercial cerrado.' });
    const fields = draft.sales_details?.documentFields ?? {};
    const subscription = draft.document_version > 0 ? fields.replacementSubscription : draft.subscription_number;
    if (!subscription?.trim()) return reply(422, { message: 'Falta la SX de la presentación anterior.' });
    await db.query(`insert into presentation_private.dossier_versions
      (operation_id, document_version, subscription, confirmed_by, confirmed_at, archived_by, draft, contract_front_pdf)
      select operation_id, document_version, $2, $3, $4, $5, to_jsonb(d)-'contract_front_pdf', contract_front_pdf
      from public.presentation_drafts d where operation_id=$1`, [id, subscription, prior.confirmed_by, prior.confirmed_at, actor.id]);
    await db.query(`insert into presentation_private.dossier_version_documents
      (operation_id, document_version, kind, content_type, content)
      select operation_id, $2, kind, content_type, content
      from public.presentation_draft_documents where operation_id=$1`, [id, draft.document_version]);
    await db.query(`insert into presentation_private.confirmation_transitions (operation_id,draft_revision,state,actor_id)
      values($1,$2,'returned',$3)`, [id, body.revision, actor.id]);
    const copied = { ...fields, replacementSubscription: subscription,
      replacementClient: fields.replacementClient || draft.client_name || '',
      replacementBrand: fields.replacementBrand || draft.brand || '',
      replacementModel: fields.replacementModel || draft.model || '', cashTransferAmount: '', cashInitialSubscription: '' };
    await db.query(`update public.presentation_drafts
      set document_version=document_version+1, prior_subscription=$2, sales_minute_revision=sales_minute_revision+1,
        sales_details=jsonb_set(sales_details,'{documentFields}',$3::jsonb,true)
      where operation_id=$1`, [id, subscription, JSON.stringify(copied)]);
    await db.query('commit');
    return reply(200, { success: true, documentVersion: draft.document_version + 1 });
  } finally {
    await db.query('rollback').catch(() => undefined);
    db.release();
  }
}

export async function downloadPresentationPdf(
  request: Request,
  privateDatabaseAvailable: boolean,
) {
  const headers = { 'Cache-Control': 'private, no-store' };
  const reject = (status: number, message: string, missing?: string[]) =>
    Response.json({ message, missing }, { status, headers });
  if (request.method !== 'GET' && request.method !== 'POST') return reject(405, 'Método inválido.');
  const actor = await verifySupabaseAccessToken({ headers: { authorization: request.headers.get('authorization') ?? '' } });
  if (!actor) return reject(401, 'Tu sesión venció.');
  const role = await getOperationalRole(actor.id);
  if (!['supervisor', 'gerente', 'direccion', 'admin'].includes(role ?? '')) return reject(403, 'Sin permiso.');
  const url = new URL(request.url);
  const id = url.searchParams.get('id');
  const kind = url.searchParams.get('kind');
  const statusOnly = request.method === 'GET' && url.searchParams.get('view') === 'status';
  if (!id || !operationIdPattern.test(id) || (!statusOnly && kind !== 'administrative' && kind !== 'cash')) {
    return reject(400, 'Venta o expediente inválido.');
  }
  const selection = role === 'supervisor'
    ? `select sale.id ${eligibleSales} and sale.id=$2`
    : `${managementConfirmedScope} and sale.id=$2`;
  const db = await pool.connect();
  try {
    await db.query(request.method === 'GET' ? 'begin read only' : 'begin');
    const { rows: [draft] } = await db.query(`
      with authorized as (${selection})
      select draft.contract_front_pdf, draft.sales_method, draft.sales_details, sale.brand, draft.document_version, draft.prior_subscription,
        staff.full_name as seller_name, nullif(trim(presenter.full_name),'') as presenter_name,
        sale.operation_date::text as sale_date, sale.subscription_number, sale.client_name, confirmation.operation_id as confirmed_operation, ${saleDebit} as debit
      from authorized join public.sales_operations sale on sale.id=authorized.id
      join public.presentation_drafts draft on draft.operation_id=sale.id
      join public.staff_members staff on staff.id=draft.seller_staff_member_id
      join public.sellers seller on seller.id=sale.seller_id and seller.staff_member_id=draft.seller_staff_member_id
      left join presentation_private.effective_confirmations confirmation on confirmation.operation_id=sale.id
      left join public.profiles presenting_profile on presenting_profile.id=confirmation.confirmed_by
      left join public.staff_members presenter on presenter.id=presenting_profile.staff_member_id
      ${request.method === 'POST' ? 'for update of draft' : ''}
    `, [actor.id,id]);
    if (!draft) return reject(404, 'El expediente está fuera de alcance o no tiene borrador vinculado.');
    if (!privateDatabaseAvailable) return reject(503, 'El almacenamiento privado de expedientes todavía no está conectado.');
    async function withPrivateRole<T>(query: () => Promise<T>): Promise<T> {
      await db.query('set local role service_role');
      const result = await query();
      await db.query('set local role none');
      return result;
    }
    const requestedVersion = url.searchParams.get('version');
    if (requestedVersion !== null && (request.method !== 'GET' || !/^\d{1,9}$/.test(requestedVersion) || Number(requestedVersion) > draft.document_version)) {
      return reject(400, 'Versión documental inválida.');
    }
    const version = requestedVersion === null ? draft.document_version : Number(requestedVersion);
    if (statusOnly) {
      const { rows } = await withPrivateRole(() => db.query(
        'select kind, document_version, now() as observed_at from presentation_private.issued_dossiers where operation_id=$1 order by document_version desc, kind', [id],
      ));
      await db.query('commit');
      return Response.json({ confirmed: Boolean(draft.confirmed_operation), issued: rows.filter(row => row.document_version === version).map(row => row.kind),
        history: rows.filter(row => row.document_version < version).map(row => ({ kind: row.kind, version: row.document_version })) }, { headers });
    }
    const { rows: [issued] } = await withPrivateRole(() => db.query(
      'select content, now() as observed_at from presentation_private.issued_dossiers where operation_id=$1 and kind=$2 and document_version=$3', [id, kind, version],
    ));
    const dossierResponse = (bytes: Uint8Array) => {
      // Only internally generated dossiers reach this immutable store. ZIP starts with a local file header.
      const zip = kind === 'cash' && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;
      const name = kind === 'cash' ? 'expediente-caja' + (zip ? '.zip' : '.pdf') : 'expediente-administrativo.pdf';
      return new Response(new Uint8Array(bytes), { headers: {
        ...headers, 'Content-Type': zip ? 'application/zip' : 'application/pdf', 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'attachment; filename="' + name + '"',
      } });
    };
    if (issued) {
      await db.query('commit');
      return dossierResponse(issued.content);
    }
    if (request.method === 'GET') return reject(404, 'El expediente todavía no fue emitido.');
    if (!draft.confirmed_operation) return reject(422, 'Confirmá la presentación antes de emitir el expediente.');
    const { postgresTemplateReader, templateVersion } = await import('./lib/presentation-template-postgres');
    const storage = postgresTemplateReader(db);
    async function issue(bytes: Uint8Array) {
      if (bytes.byteLength > 64 * 1024 * 1024) return reject(422, 'El expediente supera el tamaño de descarga permitido. Los archivos siguen guardados.');
      await withPrivateRole(() => db.query(
        'insert into presentation_private.issued_dossiers (operation_id, kind, template_version, issued_by, content, document_version) values ($1,$2,$3,$4,$5,$6)',
        [id, kind, templateVersion, actor!.id, Buffer.from(bytes), version],
      ));
      await db.query('commit');
      return dossierResponse(bytes);
    }
    if (!draft.presenter_name) return reject(422, 'Falta acreditar quién confirmó la presentación.', ['presenter']);
    const documentFields = draft.sales_details?.documentFields ?? {};
    const replacement = version > 0;
    const brand = replacement ? documentFields.replacementBrand || draft.brand : draft.brand;
    if (kind === 'cash') {
      const missing: string[] = [];
      const payments = parseCashPayments(draft.sales_details?.cashPayments);
      if (!payments) missing.push('Desglose conciliado de Caja');
      if (!draft.sale_date) missing.push('Fecha de la cantada');
      if (!draft.contract_front_pdf?.length) missing.push('contractFront');
      const manual = draft.sales_details?.documentFields ?? {};
      if (!['Sí', 'No'].includes(manual.paymentHolderDiffers)) missing.push('Acreditar titular del medio de pago');
      if (missing.length || !payments) return reject(422, 'Falta completar: ' + missing.join(', ') + '.', missing);
      const renderer = await import('./presentation-pdf-download');
      const { MissingPresentationFields } = await import('./lib/presentation-template-pdf');
      try {
        const kinds = renderer.cashRequiredDocuments(payments.amounts, payments.mercadoPagoFunding, manual.paymentHolderDiffers === 'Sí', payments.lines);
        const { rows } = await db.query(
          'select kind,content_type,content,now() as observed_at from public.presentation_draft_documents where operation_id=$1 and kind=any($2::text[])',
          [id, kinds],
        );
        const documents = new Map<string, import('./lib/presentation-dossiers').RenderedAttachment>();
        for (const row of rows) documents.set(row.kind, { type: row.content_type, bytes: new Uint8Array(row.content) });
        const missingDocuments = kinds.filter(kind => !documents.has(kind));
        if (missingDocuments.length) return reject(422, 'Faltan documentos para generar Caja.', missingDocuments);
        const template = await withPrivateRole(() => renderer.readCashTemplate(storage));
        if (!template) return reject(503, 'La plantilla privada de Caja todavía no está disponible.');
        const [year, month, day] = draft.sale_date.split('-');
        const companies = Object.fromEntries(presentationPaymentCompanyFields.map((key, index) =>
          [key, payments.amounts[index] ? presentationPaymentCompany(brand, presentationPaymentMethods[index]) : null]));
        const result = await renderer.renderCash({
          amounts: payments.amounts, lines: payments.lines, cashTransferAmount: replacement ? manual.cashTransferAmount : undefined, mercadoPagoFunding: payments.mercadoPagoFunding,
          differentPaymentHolder: manual.paymentHolderDiffers === 'Sí', contractFront: new Uint8Array(draft.contract_front_pdf), documents,
          values: {
            ...manual, ...companies, supervisor: draft.presenter_name, saleDate: [day, month, year].join('/'), seller: draft.seller_name ? 'Vendedor: ' + draft.seller_name : null,
            subscription: replacement ? manual.replacementSubscription : draft.subscription_number,
            client: replacement ? manual.replacementClient || draft.client_name : draft.client_name, brand,
            cashInitialSubscription: replacement ? draft.prior_subscription : null,
          },
        }, template);
        return await issue(result);
      } catch (error) {
        if (error instanceof MissingPresentationFields) return reject(422, 'Falta completar: ' + error.fields.join(', ') + '.', error.fields);
        throw error;
      }
    }
    const debit = String(draft.debit ?? '').trim().toLowerCase().normalize('NFD').replace(/\p{Mark}/gu, '');
    if (!draft.contract_front_pdf || !['si','no'].includes(debit)) {
      return reject(422, 'Falta el frente del contrato o el estado de adhesión al débito.',
        [...(!draft.contract_front_pdf ? ['contractFront'] : []), ...(!['si','no'].includes(debit) ? ['debit'] : [])]);
    }
    const contractHolder = draft.sales_details?.contractHolder;
    const contractNumber = replacement ? documentFields.replacementSubscription : draft.sales_details?.contractNumber;
    if (!contractHolder || !contractNumber) {
      return reject(422, 'Falta revisar el titular y el número del contrato.', ['contractHolder', 'contractNumber']);
    }
    const renderer = await import('./presentation-pdf-download');
    const config = await withPrivateRole(() => renderer.readAdministrativeTemplate(storage));
    if (!config) return reject(503, 'La plantilla privada de Minuta de Ventas aún no está disponible.');
    const { rows } = await db.query('select kind,content_type,content,now() as observed_at from public.presentation_draft_documents where operation_id=$1',[id]);
    const [year, month, day] = draft.sale_date.split('-');
    const manual = { ...draft.sales_details?.documentFields };
    if (manual.usedCar === 'No') for (const field of Object.keys(manual)) if (field.startsWith('trade')) delete manual[field];
    const paid = parseCashPayments(draft.sales_details?.cashPayments);
    const values = {
      ...manual, paidAmount: paid ? new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2 }).format(paid.reviewedTotal / 100) : null, supervisor: draft.presenter_name, saleDate: [day, month, year].join('/'),
      seller: draft.seller_name, brand, salesMethod: ({ telefonica: 'Telefónica', presencial: 'Presencial', hogar: 'Hogar' } as Record<string, string>)[draft.sales_method] ?? null,
      contractHolder, contractNumber,
      alternatePhone: draft.sales_details?.alternatePhone ?? null,
      groupOrder: draft.sales_details?.groupOrder ?? null,
      contractPlan: ({ subite: 'Subite', reencauce: 'Reencauce', volver_ahorro: 'Volver al Ahorro', no_aplica: 'No aplica' } as Record<string, string>)[draft.sales_details?.contractPlan] ?? null,
      bonus: ({ chequera: 'Chequera de beneficios oficial', patentamiento_8: 'Patentamiento 8%', sin_bonificaciones: 'Sin bonificaciones' } as Record<string, string>)[draft.sales_details?.bonus] ?? null,
      debit: debit === 'si' ? 'Sí' : 'No',
    };
    const documents = new Map<string, import('./lib/presentation-dossiers').RenderedAttachment>();
    for (const row of rows) documents.set(row.kind, { type: row.content_type, bytes: new Uint8Array(row.content) });
    const { MissingPresentationFields } = await import('./lib/presentation-template-pdf');
    try {
      const result = await renderer.renderAdministrative({
        contractFront: new Uint8Array(draft.contract_front_pdf), documents, values, debit, usedCar: manual.usedCar, debitHolderDiffers: manual.debitHolderDiffers,
      }, config);
      return await issue(result);
    } catch (error) {
      if (error instanceof MissingPresentationFields) return reject(422, error.message, error.fields);
      throw error;
    }
  } finally {
    await db.query('rollback').catch(() => undefined);
    db.release();
  }
}
