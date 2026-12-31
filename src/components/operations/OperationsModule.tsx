import { scoringStateGroup } from '../../services/scoring/pacingScoring';
import { scoringList } from './scoringList';
import { isPendingScoringLink, scoringTeamSelection } from '../../services/scoring/teamSelection';
import { PresentationIngestionDiagnostic } from './PresentationIngestionDiagnostic';
import { SellerSourceReview } from './SellerSourceReview';
import { PresentationManagementList, PresentationSaleSelector } from './PresentationSaleSelector';
import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { formatOperationalDate, periodState } from '../../utils/operationalCalendar';
import {
  FileCheck2,
  PlusCircle,
  ShieldCheck,
  ShieldAlert,
  AlertCircle,
  Car,
  Lock,
  Unlock,
  CheckCircle2,
  XCircle,
  PhoneCall,
  Search,
  Filter,
  DollarSign,
  Info,
} from 'lucide-react';
import {
  SalesOperation,
  ScoringStatus,
  ScoringSourceRow,
  BrandType,
  PlanType,
  LeadSource,
} from '../../types';
import { formatARS, canPresentToFactory } from '../../utils/businessLogic';

type OperationsView = 'cantadas' | 'presentations' | 'scoring';

interface OperationsModuleProps {
  view?: OperationsView;
  presentationId?: string;
  onBackFromPresentation?: () => void;
}

export const OperationsModule: React.FC<OperationsModuleProps> = ({ view = 'cantadas', presentationId, onBackFromPresentation }) => {
  const {
    operations,
    readScoring,
    linkScoring,
    sellers,
    teams,
    priceLists,
    currentUser,
    selectedTeamId,
    auditScoring,
    addOperation,
  } = useApp();

  const calendar = useOperationalCalendar();
  const [scoringMode, setScoringMode] = useState<'commercial' | 'nominal'>('commercial');
  const nominalScoring = view === 'scoring' && scoringMode === 'nominal';
  const [showSellerReview, setShowSellerReview] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterBrand, setFilterBrand] = useState<string>('all');
  const [filterScoring, setFilterScoring] = useState<string>('all');

  const normalize = (value?: string) => (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();

  const accessibleTeamIds = new Set(
    (currentUser.role === 'admin' || currentUser.role === 'direccion') || currentUser.role === 'rrhh'
      ? teams.map(team => team.id)
      : currentUser.role === 'supervisor'
        ? (currentUser.team_id ? [currentUser.team_id] : [])
        : currentUser.role === 'gerente' && currentUser.staff_member_id
          ? teams
              .filter(team => team.manager_staff_id === currentUser.staff_member_id)
              .map(team => team.id)
          : []
  );

  const eligibleSaleTeams = new Set(teams
    .filter(team => team.is_sales_team && accessibleTeamIds.has(team.id) &&
      (currentUser.role !== 'supervisor' || team.supervisor_staff_id === currentUser.staff_member_id))
    .map(team => team.id));
  const eligibleSaleSellers = sellers.filter(seller =>
    seller.active && seller.staff_member_id && eligibleSaleTeams.has(seller.team_id));

  const [periodSelection, setPeriodSelection] = useState<{ reader: typeof readScoring; period: string }>();
  const scoringPeriod = periodSelection?.reader === readScoring ? periodSelection.period : '';
  const [selectedState, setSelectedState] = useState<{ reader: typeof readScoring; value: string }>();
  const stateFilter = selectedState?.reader === readScoring ? selectedState.value : '';
  const [expanded, setExpanded] = useState<{ reader: typeof readScoring; id: string }>();
  const [scoringQuery, setScoringQuery] = useState(0);
  const [scoringLoading, setScoringLoading] = useState(false);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [savingLink, setSavingLink] = useState(false);
  const [linkMessage, setLinkMessage] = useState('');
  const [scoringResult, setScoringResult] = useState<{
    reader: typeof readScoring; rows: ScoringSourceRow[]; failed: boolean; stale?: boolean; refreshedAt?: string; unconfigured?: boolean;
    choices?: {target:string;name:string}[];
  }>();
  React.useEffect(() => {
    if (!nominalScoring) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        if (document.visibilityState !== 'visible') return;
        setScoringLoading(true);
        const result = await readScoring(controller.signal);
        if (!controller.signal.aborted) setScoringResult({ reader: readScoring, ...result, failed: false });
      } catch {
        if (!controller.signal.aborted) setScoringResult({ reader: readScoring, rows: [], failed: true });
      } finally {
        if (!controller.signal.aborted) {
          setScoringLoading(false);
          timer = setTimeout(refresh, 5 * 60_000);
        }
      }
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [nominalScoring, readScoring, scoringQuery]);
  const currentScoring = scoringResult?.reader === readScoring ? scoringResult : undefined;
  const canLink = currentUser.role === 'admin';
  const { rows: scoringSourceRows, canFilterPending } = scoringTeamSelection(
    currentScoring?.rows ?? [], selectedTeamId, currentUser.role,
  );
  const pendingCount = canFilterPending ? scoringSourceRows.filter(isPendingScoringLink).length : 0;
  const [order, setOrder] = useState('recent');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const visibleScoringRows = scoringList(scoringSourceRows.filter(row => {
    if (canFilterPending && pendingOnly && !isPendingScoringLink(row)) return false;
    if (stateFilter && scoringStateGroup(row.observed_category) !== stateFilter) return false;
    if (scoringPeriod && row.period !== scoringPeriod) return false;
    if (filterBrand !== 'all' && normalize(row.brand) !== normalize(filterBrand)) return false;
    if (!searchTerm) return true;
    const query = normalize(searchTerm);
    return [row.subscription_number, row.observed_category, ...Object.values(row.details ?? {})]
      .some(value => normalize(value).includes(query));
  }), order, from, to);

  // Modal states
  const [showNewOpModal, setShowNewOpModal] = useState(false);
  const [selectedOpForAudit, setSelectedOpForAudit] = useState<SalesOperation | null>(null);
  const [auditNotes, setAuditNotes] = useState('');
  const [auditStatus, setAuditStatus] = useState<ScoringStatus>('approved');
  const [auditReasons, setAuditReasons] = useState<string[]>([]);
  const [auditFeedback, setAuditFeedback] = useState<string | null>(null);

  // New operation form state
  const [newOpForm, setNewOpForm] = useState({
    client_name: '',
    client_dni: '',
    client_phone: '',
    subscription_number: '',
    brand: 'Peugeot' as BrandType,
    model: '208 Active 1.6',
    plan_type: '80/20' as PlanType,
    cuota_1_value: 245000,
    total_collected: 245000,
    factory_account: 'CTA-STELLANTIS-00912',
    used_car_flag: false,
    used_car_make: 'Chevrolet',
    used_car_model: 'Onix 1.4',
    used_car_year: 2018,
    used_car_km: 75000,
    used_car_appraisal: 11500000,
    used_car_plate: 'AA 332 KK',
    seller_id: '',
    lead_source: 'Run One' as LeadSource,
  });

  // Filter operations based on team, search, and status
  const filteredOperations = operations.filter(op => {
    if (selectedTeamId !== 'all' && op.team_id !== selectedTeamId) return false;
    if (currentUser.role === 'supervisor' && currentUser.team_id && op.team_id !== currentUser.team_id) {
      return false;
    }
    if (filterBrand !== 'all' && op.brand !== filterBrand) return false;
    if (filterScoring !== 'all' && op.scoring_status !== filterScoring) return false;
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      const matchClient = op.client_name.toLowerCase().includes(q);
      const matchDni = op.client_dni.includes(q);
      const matchSub = op.subscription_number.toLowerCase().includes(q);
      return matchClient || matchDni || matchSub;
    }
    return true;
  });

  const handleOpenAuditModal = (op: SalesOperation) => {
    setSelectedOpForAudit(op);
    setAuditStatus(op.scoring_status);
    setAuditNotes(op.scoring_notes || '');
    setAuditReasons(op.scoring_rejection_reasons || []);
    setAuditFeedback(null);
  };

  const handleSaveAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOpForAudit) return;

    if (auditStatus === 'rejected' && auditReasons.length === 0) {
      setAuditFeedback('Para rechazar el scoring, debe seleccionar al menos un motivo.');
      return;
    }

    const res = await auditScoring(selectedOpForAudit.id, auditStatus, auditNotes, auditReasons);
    setAuditFeedback(res.message);
    if (res.success) {
      setTimeout(() => {
        setSelectedOpForAudit(null);
        setAuditFeedback(null);
      }, 1200);
    }
  };

  const handleCreateOperation = async (e: React.FormEvent) => {
    e.preventDefault();
    const seller = eligibleSaleSellers.find(s => s.id === newOpForm.seller_id);
    if (!seller) return;

    const opPayload: Omit<SalesOperation, 'id' | 'status' | 'scoring_status'> = {
      date: new Date().toISOString().slice(0, 10),
      client_name: newOpForm.client_name,
      client_dni: newOpForm.client_dni,
      client_phone: newOpForm.client_phone,
      subscription_number: newOpForm.subscription_number.trim(),
      brand: newOpForm.brand,
      model: newOpForm.model,
      plan_type: newOpForm.plan_type,
      cuota_1_value: newOpForm.cuota_1_value,
      total_collected: newOpForm.total_collected,
      factory_account: newOpForm.factory_account,
      used_car_flag: newOpForm.used_car_flag,
      used_car_details: newOpForm.used_car_flag
        ? {
            make: newOpForm.used_car_make,
            model: newOpForm.used_car_model,
            year: newOpForm.used_car_year,
            kilometers: newOpForm.used_car_km,
            appraisal_value: newOpForm.used_car_appraisal,
            inspection_notes: 'Tasación peritada preliminar en concesionaria.',
            license_plate: newOpForm.used_car_plate,
          }
        : undefined,
      seller_id: seller.id,
      team_id: seller.team_id,
      lead_source: newOpForm.lead_source,
    };

    const result = await addOperation(opPayload);
    if (result.success) setShowNewOpModal(false);
    else setAuditFeedback(result.message);
  };

  return (
    <div className={view === 'scoring' ? 'min-w-0 space-y-2' : 'space-y-6'}>
      {view === 'cantadas' && <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-blue-400">
            <FileCheck2 className="w-4 h-4" />
            <span>Control Operativo</span>
          </div>
          <h2 className="text-xl font-bold text-white mt-1">
            OP Cantadas
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            <strong className="text-amber-400">Regla estricta de Fábrica:</strong> Un contrato solo puede avanzar a "Apto Presentación a Fábrica" si el llamado de Scoring figura como <strong className="text-emerald-400">APROBADO</strong>.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {view === 'cantadas' && ['admin','direccion', 'rrhh', 'gerente', 'supervisor'].includes(currentUser.role) && (
          <button
            onClick={() => setShowNewOpModal(true)}
            className="flex items-center gap-2 px-3.5 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-semibold shadow-lg shadow-blue-600/20 transition-all"
          >
            <PlusCircle className="w-3.5 h-3.5" />
            <span>Cargar Nueva Venta</span>
          </button>
          )}
        </div>
      </div>}

      {view === 'cantadas' && (currentUser.role === 'admin' || currentUser.role === 'direccion') && <PresentationIngestionDiagnostic />}

      {view === 'presentations' ? (
        currentUser.role === 'supervisor' ? <PresentationSaleSelector key={selectedTeamId + (presentationId ?? '')} initialId={presentationId} onBack={onBackFromPresentation} /> : ['admin', 'direccion', 'gerente'].includes(currentUser.role) ? <PresentationManagementList /> : <p>Tu rol no tiene acceso a Presentaciones.</p>
      ) : <>
      {view === 'cantadas' && currentUser.role === 'admin' && (
        <div className="space-y-3">
          <button type="button" aria-expanded={showSellerReview} onClick={() => setShowSellerReview(open => !open)}
            className="rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-100 hover:bg-slate-800">
            Revisar equivalencias de Parte Diario
          </button>
          {showSellerReview && <SellerSourceReview />}
        </div>
      )}

      {view === 'scoring' && <section aria-label="Consultas de Scoring"
        className="space-y-2 rounded-xl border border-slate-800 bg-slate-900 p-3 text-sm text-slate-200">
        <h2 className="font-semibold text-white">Scoring</h2>
        <div className="flex flex-wrap gap-2">
          <button type="button" aria-pressed={!nominalScoring}
            className="rounded-lg border border-slate-700 px-3 py-2 aria-pressed:bg-slate-700"
            onClick={() => setScoringMode('commercial')}>Aprobaciones efectivas</button>
          <button type="button" aria-pressed={nominalScoring}
            className="rounded-lg border border-slate-700 px-3 py-2 aria-pressed:bg-slate-700"
            onClick={() => setScoringMode('nominal')}>Consulta nominal</button>
        </div>
        {!nominalScoring && <div role="status" className="space-y-1">
          {calendar.loading ? <p>Consultando calendario comercial…</p>
            : calendar.error ? <p>{calendar.error}</p>
              : calendar.selected ? <>
                <p>{formatOperationalDate(calendar.selected.start)} al {formatOperationalDate(calendar.selected.end)}
                  {periodState(calendar.selected, calendar.today) === 'closed' && ' · Cerrado'}</p>
                <p>El total de aprobaciones efectivas está pendiente. La fuente de Scoring registra el estado informado de cada ficha sin una fecha acreditada de aprobación.</p>
              </> : <p>Sin período comercial vigente. Podés elegir un período cerrado desde el calendario.</p>}
        </div>}
      </section>}

      {(view !== 'scoring' || nominalScoring) && <div className={view === 'scoring'
        ? 'flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900 p-2 text-xs'
        : 'bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs'}>

        <div className={view === 'scoring' ? 'relative min-w-40 flex-1' : 'relative flex-1 max-w-sm'}>
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
          <input
            type="text"
            placeholder={view === 'scoring' ? 'Buscar SX, cliente, vendedor, motivo…' : 'Buscar por cliente, DNI o suscripción...'}
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>

        <div className={view === 'scoring' ? 'flex flex-wrap items-center gap-2' : 'flex items-center gap-3'}>
          <select
            aria-label="Marca"
            value={filterBrand}
            onChange={e => setFilterBrand(e.target.value)}
            className="bg-slate-950 border border-slate-800 text-slate-300 rounded-lg px-3 py-2 focus:outline-none"
          >
            <option value="all">Todas las Marcas</option>
            <option value="Peugeot">Peugeot</option>
            <option value="Fiat">Fiat</option>
            <option value="Renault">Renault</option>
            <option value="Jeep">Jeep</option>
            <option value="Citroën">Citroën</option>
            <option value="Leapmotor">Leapmotor</option>
          </select>

          {view === 'scoring' ? (
            <select aria-label="Estado informado" value={stateFilter}
              onChange={event => setSelectedState({ reader: readScoring, value: event.target.value })}
              className="bg-slate-950 border border-slate-800 text-slate-300 rounded-lg px-3 py-2">
              <option value="">Todos los estados</option>
              {[...new Set(scoringSourceRows.map(row => scoringStateGroup(row.observed_category)).filter(Boolean))].sort()
                .map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          ) : <select
            value={filterScoring}
            onChange={e => setFilterScoring(e.target.value)}
            className="bg-slate-950 border border-slate-800 text-slate-300 rounded-lg px-3 py-2 focus:outline-none"
          >
            <option value="all">Todos los Scorings</option>
            <option value="approved">Aprobados (Aptos)</option>
            <option value="pending">Pendientes de Calidad</option>
            <option value="rejected">Rechazados (Bloqueados)</option>
          </select>}
          {view === 'scoring' && <select aria-label="Mes nominal de Scoring" value={scoringPeriod}
            onChange={event => setPeriodSelection({ reader: readScoring, period: event.target.value })}
            className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-2 text-slate-300">
            <option value="">Todos los meses nominales</option>
            {[...new Set(scoringSourceRows.flatMap(row => row.period ? [row.period] : []))].sort().reverse()
              .map(period => <option key={period}>{period}</option>)}
          </select>}
          {view === 'scoring' && <>
            <select aria-label="Ordenar fichas" value={order} onChange={e => setOrder(e.target.value)}
              className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-2 text-slate-300">
              <option value="recent">Fecha · Más recientes</option>
              <option value="old">Fecha · Más antiguas</option>
              <option value="az">Cliente · A–Z</option>
              <option value="za">Cliente · Z–A</option>
            </select>
            <label className="text-sm text-slate-300">Desde <input type="date" value={from} max={to || undefined}
              className="rounded-lg border border-slate-800 bg-slate-950 p-2 [color-scheme:dark]" onChange={e => setFrom(e.target.value)} /></label>
            <label className="text-sm text-slate-300">Hasta <input type="date" value={to} min={from || undefined}
              className="rounded-lg border border-slate-800 bg-slate-950 p-2 [color-scheme:dark]" onChange={e => setTo(e.target.value)} /></label>
            {(from || to || scoringPeriod) && <button type="button" className="text-sm text-sky-300"
              onClick={() => { setFrom(''); setTo(''); setPeriodSelection(undefined); }}>Limpiar período</button>}
            {from && to && from > to && <span role="alert" className="text-amber-300">La fecha inicial debe ser anterior o igual a la final.</span>}
          </>}
        </div>
        {view === 'scoring' && <>
          {canFilterPending && (pendingCount > 0 || pendingOnly) && (
            <button type="button" aria-pressed={pendingOnly} onClick={()=>setPendingOnly(!pendingOnly)}
              className="rounded border border-amber-600/50 px-2 py-1 text-amber-300 aria-pressed:bg-amber-900/50">
              {pendingOnly ? 'Ver todos' : 'Sin vincular · '+pendingCount}
            </button>
          )}
          <button type="button" onClick={() => { setScoringLoading(true); setScoringQuery(query => query + 1); }}
            disabled={scoringLoading || !currentScoring}
            className="rounded-lg px-2 py-2 font-medium text-blue-300 hover:bg-slate-800 disabled:opacity-50">
            {scoringLoading ? 'Consultando…' : 'Actualizar consulta'}
          </button>
          <span role="status" className="whitespace-nowrap px-1 text-slate-300 tabular-nums">
            {currentScoring?.unconfigured ? 'Conexión pendiente' : visibleScoringRows.length + ' registros'}
          </span>
          {currentScoring?.stale && <span role="status" className="w-full px-1 text-amber-300">
            Datos de la última lectura válida{currentScoring.refreshedAt ? ' (' + new Date(currentScoring.refreshedAt).toLocaleString('es-AR') + ')' : ''}.
          </span>}
          {currentScoring?.failed && <span role="alert" className="w-full px-1 text-amber-300">Scoring no disponible. Volvé a intentar.</span>}
          {canLink && linkMessage && <span role="status" className="text-slate-200">{linkMessage}</span>}
        </>}
      </div>}

      {nominalScoring && <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
        <div className="overflow-auto max-h-[calc(100dvh-15rem)] md:max-h-[calc(100dvh-12rem)] min-h-40">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-950/95 text-slate-400 font-semibold border-b border-slate-800 uppercase tracking-wider text-[10px]">
              <tr>
                {['SX', 'Fecha', 'Cliente / Modelo', 'Marca / Período', 'Estado informado', 'Vendedor / Supervisor', 'Motivos', 'Comentarios'].map(title => (
                  <th key={title} className="px-3 py-3 whitespace-nowrap">{title}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {visibleScoringRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 px-4 text-center text-slate-500">
                    {currentScoring?.unconfigured
                      ? 'La conexión con las hojas de Scoring todavía no está configurada.'
                      : currentScoring && !currentScoring.failed ? 'No hay registros para estos filtros.' : '—'}
                  </td>
                </tr>
              ) : visibleScoringRows.map(row => {
                const fields = row.details ?? {};
                const assignment = canLink ? row.assignment : undefined;
                const isOpen = expanded?.reader === readScoring && expanded.id === row.id;
                const reasons = Object.entries(fields)
                  .filter(([key, value]) => key.startsWith('MOTIVO ') && value.trim())
                  .map(([, value]) => value).join(' · ');
                const comments = fields.COMENTARIOS || fields.COMENTARIO;
                return (
                  <React.Fragment key={row.id}>
                    <tr className="align-top hover:bg-slate-800/40">
                      <td className="px-3 py-3 whitespace-nowrap">
                        <button type="button" aria-expanded={isOpen}
                          onClick={() => setExpanded(isOpen ? undefined : { reader: readScoring, id: row.id })}
                          className="text-left text-blue-300 hover:underline">
                          <span className="block font-mono font-semibold text-white">{row.subscription_number}</span>
                          {isOpen ? 'Cerrar ficha' : 'Ver ficha'}
                        </button>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">{fields.FECHA || '—'}</td>
                      <td className="px-3 py-3 min-w-40">
                        <div className="font-medium text-white">{fields.CLIENTE || '—'}</div>
                        <div className="text-slate-400">{fields.MODELO || '—'}</div>
                      </td>
                      <td className="px-3 py-3 capitalize">{row.brand}<div className="text-slate-400 whitespace-nowrap">{row.period}</div></td>
                      <td className="px-3 py-3 whitespace-pre-wrap font-semibold text-white">{row.observed_category || 'Sin estado informado'}</td>
                      <td className="px-3 py-3 min-w-40">{fields.VENDEDOR || '—'}<div className="text-slate-400">{fields.SUPERVISOR || '—'}</div></td>
                      <td className="px-3 py-3 min-w-36"><div className="line-clamp-2 break-words">{reasons || '—'}</div></td>
                      <td className="px-3 py-3 min-w-48"><div className="line-clamp-2 break-words">{comments || '—'}</div></td>
                    </tr>
                    {isOpen && <tr className="bg-slate-950/70">
                      <td colSpan={8} className="p-4">
                        {assignment && <form key={assignment.key+':'+assignment.revision}
                          className="mb-3 flex flex-wrap items-center gap-2 text-xs"
                          onSubmit={async event=>{
                            event.preventDefault();
                            const target = assignment.manual ? null : String(new FormData(event.currentTarget).get('target') || '');
                            const choice = currentScoring?.choices?.find(c=>c.target===target);
                            if (savingLink || (!assignment.manual && !choice)) return;
                            const action = assignment.manual ? 'Quitar el vínculo manual' : 'Vincular con '+choice?.name;
                            if (!window.confirm(action+' para '+row.brand+' · '+row.period+' · SX '+row.subscription_number+' · '+fields.VENDEDOR+'? Esto cambia quién puede ver la ficha.')) return;
                            setSavingLink(true);
                            setLinkMessage('');
                            try {
                              await linkScoring(assignment.key,assignment.revision,target);
                              setLinkMessage(assignment.manual ? 'Vínculo retirado.' : 'Vínculo guardado.');
                            } catch {
                              setLinkMessage('No se pudo confirmar el vínculo. Revisá la ficha actualizada.');
                            } finally {
                              setScoringQuery(n=>n+1);
                              setSavingLink(false);
                            }
                          }}>
                          {assignment.manual ? <span>Vínculo manual · {assignment.name || 'Legajo sin asignación activa'}</span> :
                            <select required aria-label="Vincular a Legajos" name="target" defaultValue=""
                              className="max-w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-white">
                              <option value="">Elegir vendedor, supervisor o gerente</option>
                              {currentScoring?.choices?.map(c=><option key={c.target} value={c.target}>{c.name}</option>)}
                            </select>}
                          <button disabled={savingLink || scoringLoading || currentScoring?.stale}
                            className="rounded bg-blue-600 px-3 py-1.5 font-semibold text-white disabled:opacity-50">
                            {assignment.manual ? 'Desvincular' : 'Vincular esta SX'}
                          </button>
                        </form>}
                        {Object.keys(fields).length ? (
                          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 lg:grid-cols-4">
                            {Object.entries(fields).map(([name, value]) => {
                              const rejection = name === 'MOTIVO RECHAZO 1' || name === 'MOTIVO RECHAZO 2';
                              if (rejection && !value.trim()) return null;
                              const items = row.rejections?.[name] ?? [{ code: value, description: undefined }];
                              return (
                                <div key={name} className={rejection ? 'col-span-2 min-w-0' : name.startsWith('COMENTARIO') ? 'col-span-full' : ''}>
                                  <dt className="text-[10px] font-semibold text-slate-400">{name}</dt>
                                  {rejection ? (
                                    <dd className="mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere] text-xs leading-4 text-slate-100">
                                      {items.map(({ code, description }, index) => (
                                        <React.Fragment key={index}>
                                          {index > 0 && <br />}
                                          <strong>{code}</strong> · {description ?? 'No se encontró su equivalencia'}
                                        </React.Fragment>
                                      ))}
                                    </dd>
                                  ) : <dd className="mt-1 whitespace-pre-wrap break-words text-slate-100">{value || '—'}</dd>}
                                </div>
                              );
                            })}
                          </dl>
                        ) : 'La última lectura todavía no incluye la ficha.'}
                      </td>
                    </tr>}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>}

      {/* 4. Operations Table */}
      {view === 'cantadas' && <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-950/60 text-slate-400 font-semibold border-b border-slate-800 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-3 px-4">Fecha / Contrato</th>
                <th className="py-3 px-4">Cliente / Contacto</th>
                <th className="py-3 px-4">Vehículo & Plan</th>
                <th className="py-3 px-4">Vendedor & Equipo</th>
                <th className="py-3 px-4 text-right">Cuota 1 / Cobrado</th>
                <th className="py-3 px-4 text-center">Usado en Pago</th>
                <th className="py-3 px-4 text-center">Auditoría Scoring</th>
                <th className="py-3 px-4 text-center">Apto Fábrica</th>
                <th className="py-3 px-4 text-right">Acción Auditoría</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {filteredOperations.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center">
                    <FileCheck2 className="w-8 h-8 text-slate-600 mx-auto mb-2" />
                    <div className="text-slate-300 font-semibold text-sm">
                      Sin operaciones registradas en el período
                    </div>
                    <p className="text-xs text-slate-500 max-w-md mx-auto mt-1 mb-4">
                      Las ventas se extraen automáticamente de la base de datos PostgreSQL/Supabase o pueden registrarse manualmente mediante el botón de carga.
                    </p>
                    <button
                      onClick={() => setShowNewOpModal(true)}
                      className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-semibold shadow-md shadow-blue-600/20"
                    >
                      Cargar Primera Operación
                    </button>
                  </td>
                </tr>
              ) : (
                filteredOperations.map(op => {
                  const seller = sellers.find(s => s.id === op.seller_id);
                  const team = teams.find(t => t.id === op.team_id);
                  const isApproved = op.scoring_status === 'approved';
                  const isPending = op.scoring_status === 'pending';
                  const isRejected = op.scoring_status === 'rejected';
                  const aptoFabrica = canPresentToFactory(op.scoring_status);

                  return (
                    <tr key={op.id} className="hover:bg-slate-800/40 transition-colors">
                      <td className="py-3 px-4">
                        <div className="font-mono font-semibold text-white">
                          {op.subscription_number}
                        </div>
                        <div className="text-[11px] text-slate-400">{op.date}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-200">{op.client_name}</div>
                        <div className="text-[11px] text-slate-400">
                          DNI {op.client_dni} · {op.client_phone}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-white">
                          {op.brand} {op.model}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Plan {op.plan_type} · Lead: {op.lead_source}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-200 font-medium">{seller?.name || 'Vendedor'}</div>
                        <div className="text-[11px] text-slate-400">{team?.name.split('(')[0]}</div>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="font-mono font-semibold text-white">
                          {formatARS(op.cuota_1_value)}
                        </div>
                        <div className="text-[11px] font-mono text-emerald-400">
                          Total {formatARS(op.total_collected)}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-center">
                        {op.used_car_flag && op.used_car_details ? (
                          <div
                            className="inline-flex items-center gap-1 text-[11px] text-blue-400 font-medium cursor-help"
                            title={`${op.used_car_details.make} ${op.used_car_details.model} (${op.used_car_details.year}) - Tasación: ${formatARS(op.used_car_details.appraisal_value)}`}
                          >
                            <Car className="w-3.5 h-3.5" />
                            <span>{op.used_car_details.model}</span>
                          </div>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-center">
                        {isApproved && (
                          <div className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Aprobado</span>
                          </div>
                        )}
                        {isPending && (
                          <div className="inline-flex items-center gap-1 text-[11px] text-amber-400 font-medium">
                            <PhoneCall className="w-3.5 h-3.5" />
                            <span>Pendiente llamado</span>
                          </div>
                        )}
                        {isRejected && (
                          <div
                            className="inline-flex items-center gap-1 text-[11px] text-red-400 font-medium cursor-help"
                            title={op.scoring_rejection_reasons?.join(' | ') || 'Inconsistencias'}
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Rechazado</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-center">
                        {aptoFabrica ? (
                          <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-800 text-[11px] font-semibold text-emerald-300">
                            <Unlock className="w-3 h-3" />
                            <span>Apto Fábrica</span>
                          </div>
                        ) : (
                          <div
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-950/40 border border-red-900/60 text-[11px] font-medium text-red-300 cursor-help"
                            title="Bloqueado: El contrato requiere Scoring APROBADO por Administración para enviarse a fábrica."
                          >
                            <Lock className="w-3 h-3 text-red-400" />
                            <span>Bloqueado</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {['admin','direccion', 'rrhh'].includes(currentUser.role) && (
                          <button
                            onClick={() => handleOpenAuditModal(op)}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded text-xs transition-colors"
                          >
                            Auditar Scoring
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>}
      </>}

      {/* Modal: Audit Scoring (Quality Call) */}
      {selectedOpForAudit && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl max-w-lg w-full p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <PhoneCall className="w-4 h-4 text-blue-400" />
                  <span>Auditoría de Scoring & Calidad de Venta</span>
                </h3>
                <p className="text-xs text-slate-400">
                  {selectedOpForAudit.client_name} · Contrato {selectedOpForAudit.subscription_number}
                </p>
              </div>
              <button
                onClick={() => setSelectedOpForAudit(null)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            {auditFeedback && (
              <div
                className={`mt-3 p-3 rounded text-xs ${
                  auditStatus === 'approved'
                    ? 'bg-emerald-950/60 border border-emerald-800 text-emerald-200'
                    : 'bg-red-950/60 border border-red-800 text-red-200'
                }`}
              >
                {auditFeedback}
              </div>
            )}

            <form onSubmit={handleSaveAudit} className="mt-4 space-y-4 text-xs">
              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Dictamen de Scoring Administrativo
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAuditStatus('approved');
                      setAuditReasons([]);
                    }}
                    className={`py-2 px-3 rounded-lg border text-center font-medium transition-colors ${
                      auditStatus === 'approved'
                        ? 'bg-emerald-900/40 border-emerald-500 text-emerald-300'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    Aprobar (Habilita Fábrica)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuditStatus('pending')}
                    className={`py-2 px-3 rounded-lg border text-center font-medium transition-colors ${
                      auditStatus === 'pending'
                        ? 'bg-amber-900/40 border-amber-500 text-amber-300'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    Pendiente Llamado
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuditStatus('rejected')}
                    className={`py-2 px-3 rounded-lg border text-center font-medium transition-colors ${
                      auditStatus === 'rejected'
                        ? 'bg-red-900/40 border-red-500 text-red-300'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    Rechazar (Bloquea)
                  </button>
                </div>
              </div>

              {/* Reasons if rejected */}
              {auditStatus === 'rejected' && (
                <div className="p-3 bg-red-950/30 border border-red-900/60 rounded-lg space-y-2">
                  <label className="block text-red-300 font-semibold">
                    Motivos de Rechazo / Inconsistencias Detectadas:
                  </label>
                  {[
                    'Inconsistencia en la propuesta comercial (promesa de cuota fija)',
                    'Dudas del cliente sobre alícuota pura vs gastos administrativos',
                    'Falta de capacidad económica o Veraz negativo crítico',
                    'Disconformidad con plazos de entrega pactados',
                    'Diferencias en tasación peritada de usado',
                  ].map(reason => {
                    const checked = auditReasons.includes(reason);
                    return (
                      <label key={reason} className="flex items-start gap-2 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={e => {
                            if (e.target.checked) {
                              setAuditReasons(prev => [...prev, reason]);
                            } else {
                              setAuditReasons(prev => prev.filter(r => r !== reason));
                            }
                          }}
                          className="mt-0.5 rounded border-slate-700 text-red-600 focus:ring-0"
                        />
                        <span>{reason}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Notas del Llamado de Calidad / Auditoría
                </label>
                <textarea
                  rows={3}
                  value={auditNotes}
                  onChange={e => setAuditNotes(e.target.value)}
                  placeholder="Detallar respuestas del cliente sobre cuota, gastos de retiro, plazos de licitación y confirmación de dinero abonado..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2.5 text-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-slate-800">
                <div className="text-[11px] text-slate-500">
                  {auditStatus === 'approved' ? (
                    <span className="text-emerald-400">✓ Pasará a "Apto Presentación a Fábrica"</span>
                  ) : (
                    <span className="text-red-400">⚠ Bloqueará presentación a Fábrica</span>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedOpForAudit(null)}
                    className="px-3.5 py-1.5 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700"
                  >
                    Cerrar
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium"
                  >
                    Guardar Auditoría
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: New Operation */}
      {showNewOpModal && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <PlusCircle className="w-4 h-4 text-blue-400" />
                  <span>Registrar Nueva Operación de Venta</span>
                </h3>
                <p className="text-xs text-slate-400">
                  Carga de suscripción comercial para posterior auditoría de scoring
                </p>
              </div>
              <button
                onClick={() => setShowNewOpModal(false)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateOperation} className="mt-4 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Nombre Completo del Cliente</label>
                  <input
                    type="text"
                    required
                    value={newOpForm.client_name}
                    onChange={e => setNewOpForm({ ...newOpForm, client_name: e.target.value })}
                    placeholder="Ej. Lucas Daniel Morales"
                    className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 font-medium mb-1">DNI del Titular</label>
                  <input
                    type="text"
                    required
                    value={newOpForm.client_dni}
                    onChange={e => setNewOpForm({ ...newOpForm, client_dni: e.target.value })}
                    placeholder="Ej. 35.889.012"
                    className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Teléfono / WhatsApp</label>
                  <input
                    type="text"
                    required
                    value={newOpForm.client_phone}
                    onChange={e => setNewOpForm({ ...newOpForm, client_phone: e.target.value })}
                    placeholder="11-4567-8901"
                    className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200 font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="new-sale-seller" className="block text-slate-300 font-medium mb-1">Vendedor a cargo (obligatorio)</label>
                  <select
                    id="new-sale-seller"
                    name="seller_id"
                    required
                    value={eligibleSaleSellers.some(seller => seller.id === newOpForm.seller_id) ? newOpForm.seller_id : ''}
                    onChange={e => setNewOpForm({ ...newOpForm, seller_id: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200"
                  >
                    <option value="" disabled>
                      {eligibleSaleSellers.length ? 'Seleccioná un vendedor' : 'No hay vendedores autorizados'}
                    </option>
                    {eligibleSaleSellers.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="new-sale-subscription" className="block text-slate-300 font-medium mb-1">
                  Número de suscripción (obligatorio)
                </label>
                <input id="new-sale-subscription" name="subscription_number" required maxLength={160}
                  value={newOpForm.subscription_number}
                  onChange={event => setNewOpForm({ ...newOpForm, subscription_number: event.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200" />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Marca</label>
                  <select
                    value={newOpForm.brand}
                    onChange={e => setNewOpForm({ ...newOpForm, brand: e.target.value as BrandType })}
                    className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200"
                  >
                    <option value="Peugeot">Peugeot</option>
                    <option value="Fiat">Fiat</option>
                    <option value="Renault">Renault</option>
                    <option value="Jeep">Jeep</option>
                    <option value="Citroën">Citroën</option>
                    <option value="Leapmotor">Leapmotor</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Modelo</label>
                  <input
                    type="text"
                    required
                    value={newOpForm.model}
                    onChange={e => setNewOpForm({ ...newOpForm, model: e.target.value })}
                    placeholder="Ej. 208 Active 1.6"
                    className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Tipo de Plan</label>
                  <select
                    value={newOpForm.plan_type}
                    onChange={e => setNewOpForm({ ...newOpForm, plan_type: e.target.value as PlanType })}
                    className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200"
                  >
                    <option value="80/20">80/20</option>
                    <option value="70/30">70/30</option>
                    <option value="100%">100%</option>
                    <option value="60/40">60/40</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Valor Cuota 1 ($ARS)</label>
                  <input
                    type="number"
                    required
                    value={newOpForm.cuota_1_value}
                    onChange={e => setNewOpForm({ ...newOpForm, cuota_1_value: Number(e.target.value) })}
                    className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Total Cobrado (Cuota 1 + Seña / Sobrepauta)</label>
                  <input
                    type="number"
                    required
                    value={newOpForm.total_collected}
                    onChange={e => setNewOpForm({ ...newOpForm, total_collected: Number(e.target.value) })}
                    className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200 font-mono"
                  />
                </div>
              </div>

              {/* Usado como parte de pago toggle */}
              <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-lg">
                <label className="flex items-center gap-2 cursor-pointer text-slate-200 font-medium">
                  <input
                    type="checkbox"
                    checked={newOpForm.used_car_flag}
                    onChange={e => setNewOpForm({ ...newOpForm, used_car_flag: e.target.checked })}
                    className="rounded border-slate-700 text-blue-600 focus:ring-0"
                  />
                  <span>Toma de Vehículo Usado como parte de pago (Con Peritaje)</span>
                </label>

                {newOpForm.used_car_flag && (
                  <div className="mt-3 grid grid-cols-3 gap-2.5 pt-2 border-t border-slate-800">
                    <div>
                      <label className="block text-slate-400 text-[11px] mb-0.5">Marca Usado</label>
                      <input
                        type="text"
                        value={newOpForm.used_car_make}
                        onChange={e => setNewOpForm({ ...newOpForm, used_car_make: e.target.value })}
                        className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 text-[11px] mb-0.5">Modelo</label>
                      <input
                        type="text"
                        value={newOpForm.used_car_model}
                        onChange={e => setNewOpForm({ ...newOpForm, used_car_model: e.target.value })}
                        className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 text-[11px] mb-0.5">Año</label>
                      <input
                        type="number"
                        value={newOpForm.used_car_year}
                        onChange={e => setNewOpForm({ ...newOpForm, used_car_year: Number(e.target.value) })}
                        className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 text-[11px] mb-0.5">Kilometraje</label>
                      <input
                        type="number"
                        value={newOpForm.used_car_km}
                        onChange={e => setNewOpForm({ ...newOpForm, used_car_km: Number(e.target.value) })}
                        className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 text-[11px] mb-0.5">Tasación Concesionaria ($)</label>
                      <input
                        type="number"
                        value={newOpForm.used_car_appraisal}
                        onChange={e => setNewOpForm({ ...newOpForm, used_car_appraisal: Number(e.target.value) })}
                        className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 text-[11px] mb-0.5">Patente</label>
                      <input
                        type="text"
                        value={newOpForm.used_car_plate}
                        onChange={e => setNewOpForm({ ...newOpForm, used_car_plate: e.target.value })}
                        className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 font-mono"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowNewOpModal(false)}
                  className="px-3.5 py-2 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium shadow-md shadow-blue-600/20"
                >
                  Registrar Venta
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
