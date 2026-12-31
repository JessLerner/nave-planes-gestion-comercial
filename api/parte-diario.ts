import { databasePool } from './lib/database';
import { verifySupabaseAccessToken } from './session';
import type { ApiRequest, ApiResponse } from './lib/http';
import { prepare, readExport, source } from '../supabase/functions/sync-app-control-sales/export';
import { parseDate } from '../supabase/functions/sync-app-control-sales/sales-utils';
import type { ReferenceData, ModeloPlanItem } from '../src/components/operations/parteDiarioTypes';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const clean = (value: unknown, max = 240) =>
  typeof value === 'string' && value.trim().length <= max && !/^[=+@-]/.test(value.trim()) ? value.trim() : '';
const money = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1e12 ? value : undefined;
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' }).format();

type Option = { team_id: string; seller_id: string; supervisor_id: string; staff_id: string; supervisor: string; seller: string; branch: string | null };
async function roster(actor: string) {
  const data = await pool.query<Option>(
    `select t.id team_id, s.id seller_id, supervisor.id supervisor_id, staff.id staff_id,
            supervisor.full_name supervisor, staff.full_name seller, t.branch
       from public.profiles p
       join public.teams t on t.active and t.is_sales_team
       join public.staff_members supervisor on supervisor.id=t.supervisor_staff_id and supervisor.active
       join public.sellers s on s.team_id=t.id and s.active
       join public.staff_members staff on staff.id=s.staff_member_id and staff.active
      where p.id=$1 and (p.role='admin' or
             (p.role='supervisor' and p.team_id=t.id and p.staff_member_id=supervisor.id))
      order by supervisor.full_name, staff.full_name, t.id, s.id`, [actor]);
  return data.rows;
}

function rosterOptions(rows: Option[]) {
  return rows.map(({ team_id, seller_id, supervisor, seller }) => ({ team_id, seller_id, supervisor, seller }));
}

async function producer(endpoint: URL, body?: unknown) {
  const settings = { redirect: 'manual' as const, signal: AbortSignal.timeout(20000), cache: 'no-store' as const };
  let response = await fetch(endpoint, body ? {
    ...settings, method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body),
  } : settings);
  if (response.status === 302 || response.status === 303) {
    const target = new URL(response.headers.get('location') || '', endpoint);
    if (target.origin !== 'https://script.googleusercontent.com' || target.username || target.password) throw Error('producer_redirect');
    response = await fetch(target, settings);
  }
  if (!response.ok) throw Error('producer_http');
  return await response.json();
}

async function catalog(endpoint: URL): Promise<Pick<ReferenceData, 'modelosYPrecios' | 'origenesDatos' | 'usadoPricing'>> {
  const url = new URL(endpoint);
  url.searchParams.set('action', 'getReference');
  const envelope = await producer(url);
  const data = envelope?.data;
  if (envelope?.status !== 'success' || !Array.isArray(data?.modelosYPrecios) || !Array.isArray(data.origenesDatos)) {
    throw Error('producer_catalog');
  }
  const modelosYPrecios = data.modelosYPrecios.flatMap((row: Record<string, unknown>): ModeloPlanItem[] => {
    const marca = clean(row?.marca, 80) as ModeloPlanItem['marca'];
    const modelo = clean(row?.modelo);
    const tipoPlan = clean(row?.tipoPlan, 80);
    if (!marca || !modelo || !tipoPlan) return [];
    return [{
      marca, modelo, tipoPlan, vehiculo: clean(row.vehiculo), valorCuota1: 0,
      normal1: money(row.normal1), normal3: money(row.normal3), ultra: money(row.ultra),
      cuota1: money(row.cuota1 ?? row.ctaFabrica), ctaFabrica: money(row.cuota1 ?? row.ctaFabrica),
    }];
  });
  const pricing = data.usadoPricing;
  if (!Number.isInteger(pricing?.anioCorte) || ![pricing.descuentoHastaCorte, pricing.descuentoDesdeCorte]
    .every((value: unknown) => typeof value === 'number' && value >= 0 && value < 1)) throw Error('producer_pricing');
  return {
    modelosYPrecios,
    origenesDatos: data.origenesDatos.map((value: unknown) => clean(value, 120)).filter(Boolean),
    usadoPricing: { anioCorte: pricing.anioCorte, descuentoHastaCorte: pricing.descuentoHastaCorte, descuentoDesdeCorte: pricing.descuentoDesdeCorte },
  };
}

class Rejected extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function validateSale(body: Record<string, unknown>, refs: Awaited<ReturnType<typeof catalog>>, option: Option) {
  const idVenta = clean(body.idVenta, 36).toLowerCase();
  const fecha = parseDate(body.fecha);
  const cliente = clean(body.cliente);
  const numSuscripcion = clean(body.numSuscripcion, 160);
  if (!numSuscripcion) throw new Rejected(422, 'Ingresá Nº Suscripción/DNI.');
  if (!uuid.test(idVenta) || fecha !== today() || !cliente) throw new Rejected(422, 'Verificá el cliente y la fecha operativa de hoy.');
  const matches = refs.modelosYPrecios.filter(row =>
    row.marca === body.marca && row.modelo === body.modelo && row.tipoPlan === body.tipoPlan);
  const item = matches.length === 1 ? matches[0] : null;
  const modalidadCuota = body.modalidadCuota;
  const valorCuota1 = modalidadCuota === 'normal_1' ? item?.normal1
    : modalidadCuota === 'normal_3' ? item?.normal3 : modalidadCuota === 'ultra' ? item?.ultra : undefined;
  const cuota1 = item?.cuota1;
  const montoCobrado = money(body.montoCobrado);
  const debitoAutomatico = body.debitoAutomatico;
  const origenDato = clean(body.origenDato, 120);
  const senaOCompleta = body.senaOCompleta;
  const autorizoDescuento = senaOCompleta === 'Descuento Aprobado' ? clean(body.autorizoDescuento) : '';
  if (!item || !valorCuota1 || !cuota1 || !montoCobrado || !refs.origenesDatos.includes(origenDato) ||
      (debitoAutomatico !== 'Sí' && debitoAutomatico !== 'No') ||
      (montoCobrado >= valorCuota1 ? senaOCompleta !== 'Completa'
        : modalidadCuota === 'ultra' ||
          (senaOCompleta !== 'Seña' && !(senaOCompleta === 'Descuento Aprobado' && autorizoDescuento)))) {
    throw new Rejected(422, 'Verificá modalidad, importes, condición de cobro y origen según el catálogo vigente.');
  }
  const entregaUsado = body.entregaUsado;
  const modeloUsado = entregaUsado === 'Sí' ? clean(body.modeloUsado) : '';
  const anoUsado = entregaUsado === 'Sí' ? money(body.anoUsado) : undefined;
  const valorInfoauto = entregaUsado === 'Sí' ? money(body.valorInfoauto) : undefined;
  const valorToma = entregaUsado === 'Sí' ? money(body.valorToma) : undefined;
  if (entregaUsado !== 'No' && (entregaUsado !== 'Sí' || !modeloUsado || !anoUsado ||
      !Number.isInteger(anoUsado) || anoUsado < 1980 || anoUsado > new Date().getFullYear() + 1 || !valorInfoauto || !valorToma)) {
    throw new Rejected(422, 'Verificá los datos del usado.');
  }
  return {
    idVenta, fecha, cliente, numSuscripcion, marca: item.marca, modelo: item.modelo,
    vehiculo: item.vehiculo || item.modelo.split(/\s+/)[0], tipoPlan: item.tipoPlan, modalidadCuota, valorCuota1, cuota1,
    ctaFabrica: cuota1, montoCobrado, sobrepauta: montoCobrado - cuota1, senaOCompleta, autorizoDescuento,
    debitoAutomatico, entregaUsado, modeloUsado, anoUsado, valorInfoauto, valorToma, origenDato,
    equipoVenta: option.supervisor, vendedor: option.seller,
  };
}

function matchesIntent(body: Record<string, unknown>, payload: ReturnType<typeof validateSale>) {
  return clean(body.cliente) === payload.cliente && clean(body.numSuscripcion, 160) === payload.numSuscripcion &&
    parseDate(body.fecha) === payload.fecha && body.marca === payload.marca && body.modelo === payload.modelo &&
    body.tipoPlan === payload.tipoPlan && body.modalidadCuota === payload.modalidadCuota &&
    body.montoCobrado === payload.montoCobrado && body.senaOCompleta === payload.senaOCompleta &&
    body.debitoAutomatico === payload.debitoAutomatico && body.entregaUsado === payload.entregaUsado &&
    clean(body.origenDato, 120) === payload.origenDato &&
    (payload.senaOCompleta !== 'Descuento Aprobado' || clean(body.autorizoDescuento) === payload.autorizoDescuento) &&
    (payload.entregaUsado !== 'Sí' || (clean(body.modeloUsado) === payload.modeloUsado &&
      body.anoUsado === payload.anoUsado && body.valorInfoauto === payload.valorInfoauto && body.valorToma === payload.valorToma));
}

export async function reserveNativeSale(
  database: Pick<typeof pool, 'connect'>, actorId: string, payload: ReturnType<typeof validateSale>, option: Option,
  sourceAlreadyWritten = false,
) {
  const db = await database.connect();
  try {
    await db.query('begin');
    // Admit the intent while the calendar is locked, before the external write.
    // Retries of an already admitted identity can still recover after closure.
    await db.query("select pg_advisory_xact_lock(hashtext('naveplan.commercial.calendar'))");
    const { rows: [state] } = await db.query<{ reserved: boolean; period_id: string | null }>(
      `select exists (select 1 from public.parte_diario_submissions where sale_id=$1) as reserved,
              (select case when count(*)=1 then min(id::text)::uuid end
                 from public.monthly_config
                where commercial_closed_at is null and $2::date between start_date and end_date
                  and $2::date = (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date) as period_id`,
      [payload.idVenta, payload.fecha],
    );
    if (!state.reserved && sourceAlreadyWritten) {
      throw new Rejected(409, 'La identidad ya existe en ID Ventas. Conservá el formulario y solicitá conciliación.');
    }
    if (!state.reserved && !state.period_id) {
      throw new Rejected(409, 'No hay un período comercial vigente para registrar esta venta.');
    }
    if (!state.reserved) {
      await db.query(
        `insert into public.parte_diario_submissions
          (sale_id, actor_id, seller_id, seller_staff_id, team_id, supervisor_staff_id, branch, payload, commercial_period_id)
         select $1,p.id,s.id,staff.id,t.id,supervisor.id,t.branch,$8::jsonb,$11
          from public.profiles p join public.teams t on t.id=$5 and t.active and t.is_sales_team
          join public.sellers s on s.id=$3 and s.team_id=t.id and s.active
          join public.staff_members staff on staff.id=s.staff_member_id and staff.id=$4 and staff.active
          join public.staff_members supervisor on supervisor.id=t.supervisor_staff_id and supervisor.id=$6 and supervisor.active
         where p.id=$2 and t.branch is not distinct from $7
           and supervisor.full_name=$9 and staff.full_name=$10 and (p.role='admin' or
               (p.role='supervisor' and p.team_id=t.id and p.staff_member_id=supervisor.id))
         for share of p, t, s, staff, supervisor
         on conflict (sale_id) do nothing returning sale_id`,
        [payload.idVenta, actorId, option.seller_id, option.staff_id, option.team_id, option.supervisor_id, option.branch,
          JSON.stringify(payload), option.supervisor, option.seller, state.period_id]);
    }
    await db.query('commit');
  } catch (error) {
    await db.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    db.release();
  }
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ success: false });
  try {
    const actor = await verifySupabaseAccessToken(req);
    if (!actor) return res.status(401).json({ success: false });
    const profile = await pool.query('select role from public.profiles where id=$1', [actor.id]);
    const role = profile.rows[0]?.role;
    if (role !== 'admin' && role !== 'supervisor') return res.status(403).json({ success: false });
    if (req.method === 'GET' && req.query?.view === 'roster') {
      return res.status(200).json({ success: true, date: today(), options: rosterOptions(await roster(actor.id)) });
    }
    const configured = process.env.APP_CONTROL_VENTAS_URL;
    if (!configured) throw new Rejected(503, 'El catálogo oficial todavía no está configurado.');
    const endpoint = new URL(configured);
    if (endpoint.origin !== 'https://script.google.com' || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !/^\/macros\/s\/[\w-]+\/exec$/.test(endpoint.pathname)) throw Error('producer_url');
    const exportToken = process.env.NAVE_VENTAS_EXPORT_TOKEN;
    const requested = process.env.NAVE_PARTE_DIARIO_WRITE_ENABLED === 'true' && !!exportToken;
    const schema = requested && await pool.query("select to_regclass('public.parte_diario_submissions') is not null as ready");
    const enabled = !!(schema && schema.rows[0]?.ready);
    if (req.method === 'GET') {
      return res.status(200).json({ success: true, ...await catalog(endpoint), enabled });
    }
    if (!enabled || !exportToken) throw new Rejected(503, 'La carga está deshabilitada.');
    const body = req.body as Record<string, unknown> | undefined;
    const saleId = clean(body?.idVenta, 36).toLowerCase();
    if (!body || !uuid.test(saleId)) throw new Rejected(422, 'Identificador de venta inválido.');
    const pending = await pool.query<Option & { payload: ReturnType<typeof validateSale> }>(
      `select seller_id, seller_staff_id staff_id, team_id, supervisor_staff_id supervisor_id, branch,
              payload->>'vendedor' seller, payload->>'equipoVenta' supervisor, payload
         from public.parte_diario_submissions where sale_id=$1 and actor_id=$2`,
      [saleId, actor.id]);
    const retained = pending.rows[0];
    const option = retained ?? (await roster(actor.id)).find(row =>
      row.team_id === body.equipoVenta && row.seller_id === body.vendedor);
    if (!option || option.team_id !== body.equipoVenta || option.seller_id !== body.vendedor) {
      throw new Rejected(403, 'El vendedor debe pertenecer a un equipo comercial autorizado.');
    }
    // Use the original server-validated prices and roster snapshot for the same attempt.
    const payload = retained?.payload ?? validateSale(body, await catalog(endpoint), option);
    if (!matchesIntent(body, payload)) throw new Rejected(409, 'Este intento ya tiene datos registrados. Reintentá con el mismo formulario o solicitá conciliación.');
    if (!payload.equipoVenta || !payload.vendedor || !clean(payload.equipoVenta) || !clean(payload.vendedor)) {
      throw new Rejected(422, 'Revisá el equipo y vendedor en Legajos.');
    }
    // Refuse a pre-existing source UUID unless the same actor already owns its intent.
    const readSale = async () => {
      const { rows, legacy } = await readExport(endpoint.href, exportToken);
      const entries = prepare(rows, legacy).filter(entry => entry.id === payload.idVenta);
      if (entries.length && (entries.length !== 1 || !entries[0].sale)) throw new Rejected(409, 'La identidad requiere conciliación en ID Ventas.');
      return entries[0]?.sale;
    };
    let sale: Awaited<ReturnType<typeof readSale>>;
    if (!retained) {
      sale = await readSale();
      await reserveNativeSale(pool, actor.id, payload, option, !!sale);
    }
    const existing = await pool.query(
      `select operation_id from public.parte_diario_submissions where sale_id=$1 and actor_id=$2
         and seller_id=$3 and team_id=$4 and supervisor_staff_id=$5 and seller_staff_id=$6 and payload=$7::jsonb`,
      [payload.idVenta, actor.id, option.seller_id, option.team_id, option.supervisor_id, option.staff_id, JSON.stringify(payload)]);
    if (!existing.rowCount) throw new Rejected(409, 'La identidad de este intento no coincide con la carga registrada.');
    if (existing.rows[0].operation_id) return res.status(200).json({ success: true, idVenta: payload.idVenta });

    // The producer serializes both applications. Re-read the official export before a retry and after each POST.
    if (retained) sale = await readSale();
    if (!sale) {
      // A changed assignment never authorizes a new Sheets write on a retry.
      // An already written row can still be projected with its retained attribution.
      const authorized = (await roster(actor.id)).some(row =>
        row.team_id === option.team_id && row.seller_id === option.seller_id &&
        row.staff_id === option.staff_id && row.supervisor_id === option.supervisor_id &&
        row.supervisor === payload.equipoVenta && row.seller === payload.vendedor && row.branch === option.branch);
      if (!authorized) throw new Rejected(409, 'Legajos cambió durante el intento. Conservá el formulario y solicitá conciliación.');
      let acknowledgement;
      try { acknowledgement = await producer(endpoint, payload); } catch { /* Resolve uncertain writes by UUID. */ }
      sale = await readSale();
      if (!sale && acknowledgement?.status === 'error') {
        throw new Rejected(409, 'Apps Script rechazó la carga. Conservá el formulario y solicitá conciliación si el identificador y cliente ya existen.');
      }
    }
    if (!sale) throw new Rejected(502, 'La escritura no pudo confirmarse. Reintentá con el mismo formulario.');
    if (sale.operationDate !== payload.fecha || sale.subscriptionNumber !== payload.numSuscripcion ||
        sale.clientName !== payload.cliente || sale.sellerName !== payload.vendedor || sale.teamName !== payload.equipoVenta ||
        sale.brand !== payload.marca || sale.model !== (payload.vehiculo || null) || sale.planType !== payload.tipoPlan ||
        sale.cuota1Value !== payload.valorCuota1 || sale.totalCollected !== payload.montoCobrado ||
        Number(sale.factoryAccount) !== payload.ctaFabrica || sale.usedCarFlag !== (payload.entregaUsado === 'Sí') ||
        sale.leadSource !== payload.origenDato) {
      throw new Rejected(409, 'La fila confirmada no coincide con el intento y requiere conciliación.');
    }

    const db = await pool.connect();
    try {
      await db.query('begin');
      const locked = await db.query('select operation_id from public.parte_diario_submissions where sale_id=$1 and actor_id=$2 for update', [payload.idVenta, actor.id]);
      if (!locked.rowCount) throw Error('missing_intent');
      if (!locked.rows[0].operation_id) {
        await db.query('select pg_advisory_xact_lock(11024,10)');
        const previous = await db.query(
          `select o.id,o.seller_id,o.team_id,o.operation_date::text as date,o.client_name,o.subscription_number,o.brand,r.source_key
             from public.sales_operations o left join public.source_sync_runs r on r.id=o.source_sync_run_id
            where o.external_id=$1 for share of o`, [sale.sourceKey]);
        let operationId = previous.rows[0]?.id;
        if (operationId) {
          const row = previous.rows[0];
          if (row.source_key !== source || row.seller_id !== option.seller_id || row.team_id !== option.team_id || row.date !== sale.operationDate ||
              row.client_name !== sale.clientName || row.subscription_number !== sale.subscriptionNumber || row.brand !== sale.brand) {
            throw new Rejected(409, 'La hoja está confirmada. La operación en Cantadas requiere conciliación.');
          }
        } else {
          const run = await db.query(
            `insert into public.source_sync_runs (source_key,source_sheet,imported_by,row_count,error_count,run_status,completed_at)
              values ($1,'ID Ventas','nave-parte-diario',1,0,'completed',now()) returning id`, [source]);
          const saved = await db.query(
            `insert into public.sales_operations
                (external_id, operation_date, client_name, subscription_number, brand, model, plan_type, cuota_1_value,
                 total_collected, factory_account, used_car_flag, used_car_details, seller_id, team_id, lead_source,
                 source_sync_run_id, source_updated_at, source_team_name, cantada_source)
              values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,now(),$17,$18::jsonb)
              returning id`,
            [sale.sourceKey, sale.operationDate, sale.clientName, sale.subscriptionNumber, sale.brand, sale.model,
             sale.planType, sale.cuota1Value, sale.totalCollected, sale.factoryAccount, sale.usedCarFlag,
             sale.usedCarDetails ? JSON.stringify(sale.usedCarDetails) : null, option.seller_id, option.team_id,
             sale.leadSource, run.rows[0].id, sale.teamName, sale.cantada ? JSON.stringify(sale.cantada) : null]);
          operationId = saved.rows[0].id;
          await db.query('insert into public.app_control_sale_receipts values ($1,$2,$3)', [run.rows[0].id, sale.sourceKey, operationId]);
        }
        await db.query('update public.parte_diario_submissions set operation_id=$2, confirmed_at=now() where sale_id=$1', [payload.idVenta, operationId]);
      }
      await db.query('commit');
    } catch (error) {
      await db.query('rollback').catch(() => undefined);
      if (error instanceof Rejected) throw error;
      throw new Rejected(503, 'La escritura en la hoja está confirmada. Reintentá el mismo formulario para conciliar OP Cantadas.');
    } finally { db.release(); }
    return res.status(201).json({ success: true, idVenta: payload.idVenta });
  } catch (error) {
    if (error instanceof Rejected) return res.status(error.status).json({ success: false, message: error.message });
    return res.status(503).json({ success: false, message: 'No se pudo completar la operación. Conservá el formulario y reintentá.' });
  }
}
