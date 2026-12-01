import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Archive, CheckCircle2, Download, FileText, FileUp, Pencil, Printer, RefreshCw, Send, Tag, Users } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { getSupabaseClient } from '../../auth/supabase';
import { formatARS } from '../../utils/businessLogic';
import { installmentBucketValues, installmentColumns, UNREPORTED_SUBSCRIPTION } from '../../services/prices/priceListPresentation';
import { parseRenaultWorkbook } from '../../services/prices/renaultWorkbook';
import { parseMgCircular } from '../../services/prices/mgCircular';
import { parseAssistedWorkbook } from '../../services/prices/assistedWorkbook';
import { isCircularDate, normalizePlanIdentity, parseArgentineAmount, splitOfficialInstallment } from '../../services/prices/priceCircular';
import { parsePeugeotCircular, type PeugeotExtractedItem } from '../../services/prices/peugeotCircular';
import { extractStellantisCircularPages } from '../../services/prices/stellantisOcr';
import { archivePriceList, confirmPriceList, createAssistedDraft, createMgDraft, createPriceListUpdateDraft, createRenaultDraft, getBnaRate, getPriceLists, importPriceCircular, publishPriceList, saveOfficialValues, saveSubscriptions, type PriceListConfirmation, type PriceListItemView, type PriceListScope, type PriceListSegmentView, type PriceListSource, type PriceListVersion } from '../../services/prices/priceListsApi';
import { exportPriceListXlsx, printPriceListPdf } from '../../services/prices/priceListExport';

type LoadedData = {
  scope: PriceListScope;
  versions: PriceListVersion[];
  confirmations: PriceListConfirmation[];
  items: PriceListItemView[];
  segments: PriceListSegmentView[];
  sources: PriceListSource[];
};

const rangeLabel = (from: number, to: number) => from === to ? `Cuota ${from}` : `Cuotas ${from} a ${to}`;
const subscriptionAmount = (value?: string) => value ? Number(value) : NaN;
const optionVersionId = (option: PriceListVersion | PriceListConfirmation) => 'price_list_version_id' in option ? option.price_list_version_id : option.id;
const PRICE_LIST_BRANDS = ['Renault', 'Peugeot', 'Citroën', 'Fiat', 'Jeep/RAM', 'MG', 'Leapmotor'];
const moneyInput = (value: string) => value ? '$ ' + Number(value.split('.')[0]).toLocaleString('es-AR') + (value.includes('.') ? ',' + value.split('.')[1] : '') : '';
const moneyDigits = (value: string) => value.replace(/\D/g, '');
const CurrencyInput: React.FC<{ value: string; onChange: (value: string) => void; placeholder?: string; className?: string }> = ({ value, onChange, placeholder, className }) => <input type="text" inputMode="decimal" value={moneyInput(value)} placeholder={placeholder} onChange={event => { const amount = event.target.value.replace(/[^\d,]/g, '').replace(',', '.'); if (/^\d*(?:\.\d{0,2})?$/.test(amount)) onChange(amount); }} className={className} />;


const circularFields = {
  model: 'Modelo', planType: 'Tipo de plan', totalInstallments: 'Cantidad de cuotas',
  basicValue: 'Precio del modelo', pureInstallment: 'Cuota pura', cuota1Value: 'Cuota 1',
  upfrontStampValue: 'Sellado inicial', deliveryTerms: 'Condiciones', segments: 'Tramos',
} as const;
type CircularField = keyof typeof circularFields;
type CircularReview = {
  fields: CircularField[]; segments: string; baseKey: string; priorDate: string; priorDocumentId: string;
};
const amountForReview = (amount: number) => amount.toLocaleString('es-AR', { maximumFractionDigits: 2 });
const allCircularFields = Object.keys(circularFields) as CircularField[];

function readCircularSegments(text: string) {
  return text.split(';').map(line => line.trim()).filter(Boolean).map(line => {
    const match = line.match(/^(\d+)\s*-\s*(\d+)\s*:\s*([^|]+?)(?:\s*\|\s*([^|]+?)\s*\|\s*(incluido|adicional))?$/i);
    if (!match) throw new Error('Revisá el formato de cada tramo y del sellado.');
    const amount = parseArgentineAmount(match[3]);
    const stamp = match[4] ? parseArgentineAmount(match[4]) : 0;
    if (amount === null || stamp === null) throw new Error('Revisá los importes de los tramos.');
    return { from: Number(match[1]), to: Number(match[2]), ...splitOfficialInstallment(amount, stamp, match[5]?.toLowerCase() === 'incluido') };
  });
}

export const PriceListModule: React.FC = () => {
  const { session } = useAuth();
  const [data, setData] = useState<LoadedData | null>(null);
  const [selectedVersionId, setSelectedVersionId] = useState('');
  const [subscriptions, setSubscriptions] = useState<Record<string, { normal1: string; normal3: string; ultra: string }>>({});
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [renaultFile, setRenaultFile] = useState<File | null>(null);
  const [effectiveDate, setEffectiveDate] = useState('');
  const [baseSurcharge, setBaseSurcharge] = useState('');
  const [editingOfficialValues, setEditingOfficialValues] = useState(false);
  const [officialValues, setOfficialValues] = useState<Record<string, string>>({});
  const [showHistory, setShowHistory] = useState(false);
  const [historyMonth, setHistoryMonth] = useState('');
  const [selectedBrand, setSelectedBrand] = useState('Renault');
  const [mgFiles, setMgFiles] = useState<File[]>([]);
  const [mgRate, setMgRate] = useState('');
  const [mgRateSource, setMgRateSource] = useState('Manual');
  const [assistedFiles, setAssistedFiles] = useState<File[]>([]);
  const [assistedMapping, setAssistedMapping] = useState<File | null>(null);
  const [peugeotFile, setPeugeotFile] = useState<File | null>(null);
  const [peugeotItems, setPeugeotItems] = useState<PeugeotExtractedItem[]>([]);
  const [peugeotWarnings, setPeugeotWarnings] = useState<string[]>([]);
  const [circularIssuedOn, setCircularIssuedOn] = useState('');
  const [circularEffectiveDate, setCircularEffectiveDate] = useState('');
  const [circularReview, setCircularReview] = useState<CircularReview[]>([]);
  const [circularSubmitted, setCircularSubmitted] = useState(false);
  const [peugeotProgress, setPeugeotProgress] = useState<number | null>(null);
  const [peugeotReviewed, setPeugeotReviewed] = useState(false);
  const [updateMode, setUpdateMode] = useState<'partial' | 'full'>('partial');
  const [updateItems, setUpdateItems] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const response = await getPriceLists(session.access_token);
      const next: LoadedData = {
        scope: response.scope || 'supervisor', versions: response.versions || [], confirmations: response.confirmations || [],
        items: response.items || [], segments: response.segments || [], sources: response.sources || [],
      };
      const options = next.scope === 'manage' ? next.versions.filter(version => version.status !== 'archived') : next.confirmations;
      setData(next);
      setSelectedVersionId(current => options.some(option => optionVersionId(option) === current)
        ? current : (options.find(option => option.brand === selectedBrand) ? optionVersionId(options.find(option => option.brand === selectedBrand)!) : (options[0] ? optionVersionId(options[0]) : '')));
      setSubscriptions(Object.fromEntries(next.items.map(item => [item.id, { normal1: String(item.normal_1 ?? item.subscription_normal_1 ?? ''), normal3: String(item.normal_3 ?? item.subscription_normal_3 ?? ''), ultra: String(item.ultra ?? item.subscription_ultra ?? '') }])));
      setOfficialValues(Object.fromEntries(next.items.flatMap(item => [
        [`${item.id}:basic`, String(item.basic_value)], [`${item.id}:pure`, String(item.pure_installment)], [`${item.id}:c0`, String(item.upfront_stamp_value ?? 0)], [`${item.id}:c1`, String(item.cuota_1_value ?? 0)], [`${item.id}:n1`, String(item.subscription_normal_1 ?? '')], [`${item.id}:n3`, String(item.subscription_normal_3 ?? '')], [`${item.id}:ultra`, String(item.subscription_ultra ?? '')], [`${item.id}:delivery`, item.delivery_terms || ''],
      ]).concat(next.segments.flatMap(segment => [[`${segment.id}:quota`, String(segment.total_value)]]))));
      setMessage('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudieron cargar las listas.');
    } finally { setLoading(false); }
  }, [selectedBrand, session]);

  useEffect(() => { void load(); }, [load]);

  const selectedItems = useMemo(() => data?.items.filter(item => item.price_list_version_id === selectedVersionId) || [], [data, selectedVersionId]);
  const displaySegments = useMemo(() => new Map(selectedItems.map(item => [item.id, installmentBucketValues(
    (data?.segments || []).filter(segment => segment.price_list_item_id === item.id).map(segment => ({
      from: segment.installment_from, to: segment.installment_to, quotaValue: Number(segment.total_value),
    })), item.total_installments,
  )])), [data?.segments, selectedItems]);
  const installmentHeaders = useMemo(() => installmentColumns(selectedItems.map(item => ({
    totalInstallments: item.total_installments,
    segments: (data?.segments || []).filter(segment => segment.price_list_item_id === item.id).map(segment => ({ from: segment.installment_from, to: segment.installment_to, quotaValue: Number(segment.total_value) })),
  }))), [data?.segments, selectedItems]);

  const runAction = async (action: () => Promise<unknown>, success: string) => {
    setSaving(true);
    try { await action(); setMessage(success); await load(); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo guardar el cambio.'); }
    finally { setSaving(false); }
  };

  const importRenault = async () => {
    if (!session || !renaultFile || !effectiveDate || Number(moneyDigits(baseSurcharge)) <= 0) return setMessage('Seleccioná el Excel, su vigencia y una sobrepauta base mayor que cero.');
    setSaving(true);
    try {
      const items = parseRenaultWorkbook(await renaultFile.arrayBuffer());
      const supabase = await getSupabaseClient();
      if (!supabase) throw new Error('No se pudo conectar al almacenamiento seguro.');
      const path = `price-lists/renault/${Date.now()}-${renaultFile.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const upload = await supabase.storage.from('commercial-documents').upload(path, renaultFile, { contentType: renaultFile.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', upsert: false });
      if (upload.error) throw upload.error;
      await createRenaultDraft(session.access_token, { name: `Lista Renault ${effectiveDate}`, effective_date: effectiveDate, base_surcharge: Number(moneyDigits(baseSurcharge)), document: { filename: renaultFile.name, path, mime_type: renaultFile.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', byte_size: renaultFile.size }, items });
      setRenaultFile(null); setBaseSurcharge(''); setMessage('Borrador Renault creado para revisión.'); await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo importar el Excel Renault.'); }
    finally { setSaving(false); }
  };
  const importMg = async () => {
    if (!session || !mgFiles.length || !effectiveDate || Number(moneyDigits(baseSurcharge)) <= 0 || Number(mgRate) <= 0) return setMessage('Seleccioná los PDFs MG, vigencia, sobrepauta y cotización.');
    setSaving(true); try { const parsed = await Promise.all(mgFiles.map(async file => ({ file, items: await parseMgCircular(await file.arrayBuffer()).catch(() => null) }))); const source = parsed.find(candidate => candidate.items); if (!source?.items) throw new Error('No se encontró la circular MG con la tabla de valores.'); const supabase = await getSupabaseClient(); if (!supabase) throw new Error('No se pudo conectar al almacenamiento seguro.'); const documents = await Promise.all(mgFiles.map(async file => { const path = `price-lists/mg/${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`; const upload = await supabase.storage.from('commercial-documents').upload(path, file, { contentType: 'application/pdf', upsert: false }); if (upload.error) throw upload.error; return { filename: file.name, path, mime_type: 'application/pdf', byte_size: file.size }; })); await createMgDraft(session.access_token, { name: `Lista MG ${effectiveDate}`, effective_date: effectiveDate, base_surcharge: Number(moneyDigits(baseSurcharge)), exchange_rate: Number(mgRate), exchange_rate_source: mgRateSource, document: documents[0], documents, items: source.items }); setMessage('Borrador MG creado en pesos para revisión.'); await load(); } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo importar MG.'); } finally { setSaving(false); }
  };
  const importAssisted = async () => {
    if (!session || !assistedFiles.length || !assistedMapping || !effectiveDate || Number(moneyDigits(baseSurcharge)) <= 0) return setMessage('Adjuntá las circulares oficiales, el Excel de carga, la vigencia y una sobrepauta base mayor que cero.');
    setSaving(true);
    try {
      const items = parseAssistedWorkbook(await assistedMapping.arrayBuffer());
      const supabase = await getSupabaseClient();
      if (!supabase) throw new Error('No se pudo conectar al almacenamiento seguro.');
      const documents = await Promise.all(assistedFiles.map(async file => {
        const path = `price-lists/${selectedBrand.toLowerCase().replace(/[^a-z0-9]+/g, '-')}/${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
        const upload = await supabase.storage.from('commercial-documents').upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false });
        if (upload.error) throw upload.error;
        return { filename: file.name, path, mime_type: file.type || 'application/octet-stream', byte_size: file.size };
      }));
      await createAssistedDraft(session.access_token, { brand: selectedBrand, name: `Lista ${selectedBrand} ${effectiveDate}`, effective_date: effectiveDate, base_surcharge: Number(moneyDigits(baseSurcharge)), document: documents[0], documents, items });
      setAssistedFiles([]); setAssistedMapping(null); setBaseSurcharge(''); setMessage('Borrador creado con circulares asociadas. Revisá cada valor antes de publicarlo.'); await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo crear el borrador asistido.'); }
    finally { setSaving(false); }
  };
  const extractPeugeot = async () => {
    if (!peugeotFile) return setMessage('Adjuntá la circular oficial Peugeot en PDF.');
    setSaving(true); setPeugeotProgress(0); setPeugeotItems([]); setPeugeotWarnings([]); setPeugeotReviewed(false);
    try {
      const pages = await extractStellantisCircularPages(await peugeotFile.arrayBuffer(), setPeugeotProgress);
      const extraction = parsePeugeotCircular(pages);
      setPeugeotItems(extraction.items); setPeugeotWarnings(extraction.warnings);
      setCircularIssuedOn(extraction.issuedOn || '');
      setCircularSubmitted(false);
      setCircularReview(extraction.items.map(item => ({
        fields: allCircularFields.filter(field => item[field] !== null && item[field] !== 0),
        segments: item.segments.map(segment => {
          const total = amountForReview(segment.quotaValue + (segment.stampValue || 0));
          return segment.from + '-' + segment.to + ': ' + total + (segment.stampValue ? ' | ' + amountForReview(segment.stampValue) + ' | incluido' : '');
        }).join('; '),
        baseKey: '', priorDate: '', priorDocumentId: '',
      })));
      setMessage(extraction.items.length ? `Se extrajeron ${extraction.items.length} plan(es). Revisá los avisos y corregí las celdas necesarias antes de guardar.` : 'No se pudieron alinear planes completos. Revisá el PDF y los avisos.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo leer la circular Peugeot.'); }
    finally { setSaving(false); setPeugeotProgress(null); }
  };
  const updatePeugeotItem = (index: number, patch: Partial<PeugeotExtractedItem>) => {
    setPeugeotReviewed(false);
    setPeugeotItems(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item));
  };
  const updateCircularReview = (index: number, patch: Partial<CircularReview>) => {
    setPeugeotReviewed(false);
    setCircularReview(current => current.map((row, itemIndex) => itemIndex === index ? { ...row, ...patch } : row));
  };
  const importPeugeot = async () => {
    setCircularSubmitted(true);
    if (!session || !peugeotFile || !peugeotItems.length || !isCircularDate(circularIssuedOn) || !isCircularDate(circularEffectiveDate)) {
      return setMessage('Extraé la circular e indicá las fechas de emisión y vigencia verificadas.');
    }
    if (!peugeotReviewed) return setMessage('Confirmá que revisaste las identidades y valores contra la circular oficial.');
    setSaving(true);
    try {
      const items = peugeotItems.map((item, index) => {
        const review = circularReview[index];
        const fields = Object.fromEntries(review.fields.map(field => [field, field === 'segments' ? readCircularSegments(review.segments) : item[field]]));
        return {
          planIdentity: item.planIdentity, fields, confirmNew: review.baseKey === 'new',
          ...(review.baseKey && review.baseKey !== 'new' ? {
            legacy: { sourceKey: review.baseKey, issuedOn: review.priorDate, documentId: review.priorDocumentId },
          } : {}),
        };
      });
      const identities = items.map(item => normalizePlanIdentity(item.planIdentity));
      if (identities.some(identity => !identity) || new Set(identities).size !== identities.length) {
        throw new Error('Revisá las identidades de plan vacías o repetidas.');
      }
      const supabase = await getSupabaseClient();
      if (!supabase) throw new Error('No se pudo conectar al almacenamiento seguro.');
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await peugeotFile.arrayBuffer()));
      const digest = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      const path = 'price-lists/peugeot/' + session.user.id + '/' + digest + '.pdf';
      const upload = await supabase.storage.from('commercial-documents').upload(path, peugeotFile, { contentType: 'application/pdf', upsert: false });
      if (upload.error && String(upload.error.statusCode) !== '409' && !/already exists|duplicate/i.test(upload.error.message)) throw upload.error;
      const result = await importPriceCircular(session.access_token, {
        brand: 'Peugeot', issued_on: circularIssuedOn, effective_date: circularEffectiveDate, expected_base_version_id: circularBaseId, base_surcharge: Number(moneyDigits(baseSurcharge)),
        document: { filename: peugeotFile.name, path, mime_type: 'application/pdf', byte_size: peugeotFile.size }, items,
      });
      setPeugeotFile(null); setPeugeotItems([]); setPeugeotWarnings([]); setPeugeotReviewed(false); setBaseSurcharge('');
      await load();
      setSelectedVersionId(result.version_id);
      setMessage(result.existing_published ? 'La circular ya está registrada en la lista publicada.' : 'Borrador guardado para revisión de Administración.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo guardar el borrador Peugeot.'); }
    finally { setSaving(false); }
  };

  if (loading) return <div className="py-16 text-center text-sm text-slate-400">Cargando listas de precios…</div>;
  if (!data) return <div className="py-16 text-center text-sm text-rose-300">{message || 'No se pudo cargar el módulo.'}</div>;

  const options = data.scope === 'manage' ? data.versions.filter(version => version.status !== 'archived') : data.confirmations;
  const visibleOptions = options.filter(option => option.brand === selectedBrand);
  const historyVersions = data.scope === 'manage' ? data.versions.filter(version => version.brand === selectedBrand && version.status === 'archived' && (!historyMonth || version.effective_date.startsWith(historyMonth))) : [];
  const isManage = data.scope === 'manage';
  const circularBase = visibleOptions.find(option => 'status' in option && option.status === 'draft')
    || visibleOptions.find(option => 'status' in option && option.status === 'published_to_managers');
  const circularBaseId = circularBase ? optionVersionId(circularBase) : '';
  const circularBaseItems = data.items.filter(item => item.price_list_version_id === circularBaseId);
  const legacyCircularItems = circularBaseItems.filter(item => !item.circular_identity);
  const circularBaseSources = data.sources.filter(source => source.price_list_version_id === circularBaseId);
  const selectedConfirmation = data.confirmations.find(item => item.price_list_version_id === selectedVersionId);
  const managerPending = data.scope === 'manager' && selectedConfirmation?.status === 'pending';
  const selectedVersion = data.versions.find(item => item.id === selectedVersionId);
  const isRenault = (selectedVersion?.brand || selectedConfirmation?.brand) === 'Renault';
  const managerCanEdit = data.scope === 'manager'
    && Boolean(selectedConfirmation && ['pending', 'confirmed'].includes(selectedConfirmation.status))
    && selectedItems.length > 0
    && selectedItems.every(item => item.normal_1 != null && item.normal_3 != null && item.ultra != null);
  const exportOptions = selectedVersion || selectedConfirmation ? { brand: (selectedVersion || selectedConfirmation)!.brand, effectiveDate: (selectedVersion || selectedConfirmation)!.effective_date, items: selectedItems, segments: data.segments, includeCuota1: isManage } : null;
  const saveOfficial = () => runAction(() => saveOfficialValues(session!.access_token, selectedVersionId, selectedItems.map(item => ({
    item_id: item.id,
    basic_value: Number(officialValues[`${item.id}:basic`]), pure_installment: Number(officialValues[`${item.id}:pure`]), cuota_1_value: Number(officialValues[`${item.id}:c1`]), upfront_stamp_value: Number(officialValues[`${item.id}:c0`]), normal_1: subscriptionAmount(officialValues[`${item.id}:n1`]), normal_3: subscriptionAmount(officialValues[`${item.id}:n3`]), ultra: subscriptionAmount(officialValues[`${item.id}:ultra`]), delivery_terms: officialValues[`${item.id}:delivery`],
    segments: (data.segments || []).filter(segment => segment.price_list_item_id === item.id).map(segment => ({ id: segment.id, quota_value: Number(officialValues[`${segment.id}:quota`]) })),
  }))), 'Lista actualizada. Los nuevos importes ya están disponibles.');
  const saveUpdateDraft = () => {
    const source = (data.sources || []).find((entry: any) => entry.price_list_version_id === selectedVersionId) as any;
    const affected = selectedItems.filter(item => updateItems[item.id]);
    if (!source?.commercial_document_id) return setMessage('La lista no tiene una fuente oficial asociada para respaldar el borrador.');
    if (!affected.length) return setMessage('Seleccioná al menos un plan afectado.');
    const decisions = selectedItems.map(item => updateItems[item.id]
      ? { action: 'replace', baseId: item.id, incomingId: `update-${item.id}`, confirmed: true }
      : { action: 'keep', baseId: item.id });
    const incoming = affected.map(item => ({ id: `update-${item.id}`, document_id: source.commercial_document_id, data: {
      source_key: item.source_key || item.id, model: item.model, plan_type: item.plan_type, total_installments: item.total_installments,
      basic_value: Number(officialValues[`${item.id}:basic`]), pure_installment: Number(officialValues[`${item.id}:pure`]), cuota_1_value: Number(officialValues[`${item.id}:c1`]), upfront_stamp_value: Number(officialValues[`${item.id}:c0`]), base_surcharge: Number(item.base_surcharge), delivery_terms: officialValues[`${item.id}:delivery`] || null,
      segments: (data.segments || []).filter(segment => segment.price_list_item_id === item.id).map(segment => ({ installment_from: segment.installment_from, installment_to: segment.installment_to, quota_value: Number(officialValues[`${segment.id}:quota`]) - Number(segment.stamp_value || 0), stamp_value: Number(segment.stamp_value || 0), source_label: segment.source_label || null })),
    }}));
    return runAction(() => createPriceListUpdateDraft(session!.access_token, { base_version_id: selectedVersionId, mode: updateMode, confirm_full_replacement: updateMode === 'full', decisions, incoming }), 'Borrador completo guardado. La lista publicada conserva su historial.');
  };

  return <div className="space-y-5">
    <section className="flex flex-col gap-4 rounded-xl border border-slate-800 bg-slate-900 p-5 md:flex-row md:items-center md:justify-between">
      <div>
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-blue-400"><Tag className="h-4 w-4" />Listas de precios</div>
        <h2 className="mt-1 text-xl font-bold text-white">{isManage ? 'Circulares y publicación comercial' : data.scope === 'manager' ? 'Confirmación por estructura' : 'Lista de precios vigente'}</h2>
        <p className="mt-1 text-xs text-slate-400">{isManage ? 'La lista se publica primero para Gerencia.' : data.scope === 'manager' ? 'Confirmá los valores para habilitarlos a tus supervisores.' : 'Valores vigentes para tu estructura comercial.'}</p>
      </div>
      <button onClick={() => void load()} className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"><RefreshCw className="h-3.5 w-3.5" />Actualizar</button>
    </section>

    <div role="status" className={!message ? 'sr-only' : `rounded-lg border px-4 py-3 text-sm ${/guardad|confirmad|publicad/i.test(message) ? 'border-emerald-700/60 bg-emerald-950/40 text-emerald-200' : 'border-amber-700/60 bg-amber-950/40 text-amber-200'}`}>{message}</div>

    <section className="rounded-xl border border-slate-800 bg-slate-900 p-3"><div className="mb-2 px-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Elegí una marca</div><div className="flex gap-2 overflow-x-auto pb-1">{PRICE_LIST_BRANDS.map(brand => <button key={brand} onClick={() => { setSelectedBrand(brand); const first = options.find(option => option.brand === brand); setSelectedVersionId(first ? optionVersionId(first) : ''); }} className={`whitespace-nowrap rounded-lg border px-3 py-2 text-xs font-semibold ${selectedBrand === brand ? 'border-blue-500 bg-blue-600 text-white' : 'border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'}`}>{brand}</button>)}</div></section>
    {isManage && selectedBrand === 'Renault' && <section className="rounded-xl border border-blue-700/50 bg-gradient-to-br from-blue-950/50 to-slate-900 p-5"><div className="flex items-start gap-3"><div className="rounded-lg bg-blue-500/15 p-2 text-blue-300"><FileUp className="h-5 w-5" /></div><div><h3 className="font-semibold text-slate-100">Nueva lista Renault</h3><p className="mt-1 text-xs text-slate-400">Subí la circular Excel, elegí vigencia y definí la sobrepauta base para generar un borrador revisable.</p></div></div><div className="mt-4 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_auto_auto]"><label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-dashed border-blue-400/70 bg-blue-500/10 px-3 text-xs font-semibold text-blue-100 hover:bg-blue-500/20"><FileUp className="h-4 w-4" /><span className="truncate">{renaultFile?.name || 'Seleccionar archivo Excel (.xlsx)'}</span><input type="file" accept=".xlsx" onChange={event => setRenaultFile(event.target.files?.[0] || null)} className="sr-only" /></label><input type="date" value={effectiveDate} onChange={event => setEffectiveDate(event.target.value)} aria-label="Vigencia" className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white" /><input type="number" min="1" placeholder="Sobrepauta base" value={baseSurcharge} onChange={event => setBaseSurcharge(event.target.value)} className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white" /><button disabled={saving} onClick={() => void importRenault()} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50">Crear borrador</button></div></section>}
    {isManage && selectedBrand === 'MG' && <section className="rounded-xl border border-blue-700/50 bg-gradient-to-br from-blue-950/50 to-slate-900 p-5"><div className="flex items-start gap-3"><div className="rounded-lg bg-blue-500/15 p-2 text-blue-300"><FileUp className="h-5 w-5" /></div><div><h3 className="font-semibold text-slate-100">Nueva lista MG</h3><p className="mt-1 text-xs text-slate-400">Seleccioná las dos circulares: valores y adjudicación asegurada.</p></div></div><div className="mt-4 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_auto_auto_auto_auto]"><label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-dashed border-blue-400/70 bg-blue-500/10 px-3 text-xs font-semibold text-blue-100 hover:bg-blue-500/20"><FileUp className="h-4 w-4" /><span className="truncate">{mgFiles.length ? `${mgFiles.length} PDFs seleccionados` : 'Seleccionar circulares MG (.pdf)'}</span><input type="file" accept=".pdf" multiple onChange={event => setMgFiles(Array.from(event.target.files || []))} className="sr-only" /></label><input type="date" value={effectiveDate} onChange={event => setEffectiveDate(event.target.value)} className="rounded bg-slate-950 px-3 py-2 text-xs text-white"/><input type="number" min="1" value={baseSurcharge} placeholder="Sobrepauta base" onChange={event=>setBaseSurcharge(event.target.value)} className="rounded bg-slate-950 px-3 py-2 text-xs text-white"/><input type="number" value={mgRate} placeholder="Dólar vendedor" onChange={event=>{setMgRate(event.target.value);setMgRateSource('Manual')}} className="rounded bg-slate-950 px-3 py-2 text-xs text-white"/><button onClick={() => void runAction(async()=>{const rate=await getBnaRate(session!.access_token);setMgRate(String(rate.exchange_rate));setMgRateSource(rate.exchange_rate_source);},'Cotización BNA cargada.')} className="rounded border border-blue-700 px-3 py-2 text-xs text-blue-100">Traer BNA</button><button disabled={saving} onClick={()=>void importMg()} className="rounded bg-blue-600 px-3 py-2 text-xs font-semibold text-white">Crear borrador</button></div></section>}

    {isManage && selectedBrand === 'Peugeot' && <form aria-labelledby="circular-title" method="post" action="/api/price-lists" noValidate
      onSubmit={event => { event.preventDefault(); void importPeugeot(); }}
      className="space-y-4 rounded-xl border border-blue-700/50 bg-slate-900 p-5 text-sm">
      <h3 id="circular-title" className="font-semibold text-slate-100">Circular Peugeot</h3>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1">Circular oficial en PDF
          <input name="circular" type="file" accept=".pdf,application/pdf" disabled={saving} onChange={event => {
            setPeugeotFile(event.target.files?.[0] || null); setPeugeotItems([]); setPeugeotWarnings([]);
            setCircularIssuedOn(''); setCircularEffectiveDate(''); setPeugeotReviewed(false); setCircularSubmitted(false);
          }} />
        </label>
        <button type="button" disabled={saving || !peugeotFile} onClick={() => void extractPeugeot()}
          className="rounded border border-blue-500 px-3 py-2 text-blue-100 disabled:opacity-50">
          {peugeotProgress === null ? 'Extraer PDF' : 'Leyendo ' + Math.round(peugeotProgress * 100) + '%'}
        </button>
      </div>
      {peugeotWarnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-amber-200">
        {peugeotWarnings.map((warning, index) => <li key={index}>{warning}</li>)}
      </ul>}
      {peugeotItems.length > 0 && <>
        <div className="flex flex-wrap gap-3">
          <label className="grid gap-1">Fecha de emisión
            <input name="issued_on" type="date" required value={circularIssuedOn}
              aria-invalid={circularSubmitted && !isCircularDate(circularIssuedOn)} aria-describedby="circular-dates"
              onChange={event => { setCircularIssuedOn(event.target.value); setPeugeotReviewed(false); }} className="rounded bg-slate-950 p-2" />
          </label>
          <label className="grid gap-1">Vigencia de la circular
            <input name="effective_date" type="date" required value={circularEffectiveDate}
              aria-invalid={circularSubmitted && !isCircularDate(circularEffectiveDate)} aria-describedby="circular-dates"
              onChange={event => { setCircularEffectiveDate(event.target.value); setPeugeotReviewed(false); }} className="rounded bg-slate-950 p-2" />
          </label>
          <label className="grid gap-1">Sobrepauta base para planes nuevos
            <input name="base_surcharge" type="number" min="1" value={baseSurcharge} onChange={event => setBaseSurcharge(event.target.value)}
              className="rounded bg-slate-950 p-2" />
          </label>
        </div>
        <p id="circular-dates" className="text-slate-300">Verificá ambas fechas en el PDF. La fecha de emisión ordena los cambios de cada campo.</p>
        {peugeotItems.map((item, index) => {
          const review = circularReview[index];
          const matchingPlan = circularBaseItems.some(plan => plan.circular_identity === normalizePlanIdentity(item.planIdentity));
          return <fieldset key={item.sourceKey} disabled={saving} className="space-y-3 rounded border border-slate-700 p-3">
            <legend className="px-1 font-semibold">{item.planIdentity || 'Identidad pendiente'} · {item.model}</legend>
            <label className="grid max-w-xs gap-1">Identidad estable del plan según la circular
              <input name={'plan_identity_' + index} value={item.planIdentity} onChange={event => updatePeugeotItem(index, { planIdentity: event.target.value })}
                className="rounded bg-slate-950 p-2" />
            </label>
            {circularBaseItems.length > 0 && !matchingPlan && <div className="flex flex-wrap gap-3">
              <label className="grid gap-1">Correspondencia con la lista base
                <select name={'base_plan_' + index} value={review.baseKey}
                  onChange={event => updateCircularReview(index, { baseKey: event.target.value, priorDate: '', priorDocumentId: '' })}
                  className="rounded bg-slate-950 p-2">
                  <option value="">Seleccioná un plan o revisá la identidad</option><option value="new">Confirmo que es un plan nuevo</option>
                  {legacyCircularItems.map(plan => <option key={plan.id} value={plan.source_key}>{plan.model} · {plan.plan_type} · {plan.source_key}</option>)}
                </select>
              </label>
              {review.baseKey && review.baseKey !== 'new' && <>
                <label className="grid gap-1">Fuente oficial de los valores previos del plan
                  <select name={'prior_document_' + index} value={review.priorDocumentId}
                    onChange={event => {
                      const source = circularBaseSources.find(entry => entry.commercial_document_id === event.target.value);
                      updateCircularReview(index, { priorDocumentId: event.target.value, priorDate: source?.issued_on || '' });
                    }} className="rounded bg-slate-950 p-2">
                    <option value="">Seleccioná la fuente oficial</option>
                    {circularBaseSources.map(source => <option key={source.commercial_document_id} value={source.commercial_document_id}>{source.original_filename}</option>)}
                  </select>
                </label>
                <label className="grid gap-1">Fecha de emisión de la fuente previa
                  <input name={'prior_date_' + index} type="date" value={review.priorDate}
                    onChange={event => updateCircularReview(index, { priorDate: event.target.value })} className="rounded bg-slate-950 p-2" />
                </label>
              </>}
            </div>}
            {item.reviewNotes.length > 0 && <ul className="list-disc pl-5 text-amber-200">{item.reviewNotes.map(note => <li key={note}>{note}</li>)}</ul>}
            <p className="text-slate-300">Marcá sólo los campos que esta circular modifica.</p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {allCircularFields.map(field => <div key={field} className={'space-y-1 ' + (field === 'segments' ? 'sm:col-span-2' : '')}>
                <label className="flex gap-2">
                  <input type="checkbox" name={'apply_' + index + '_' + field} checked={review.fields.includes(field)}
                    onChange={event => updateCircularReview(index, { fields: event.target.checked ? [...review.fields, field] : review.fields.filter(value => value !== field) })} />
                  Aplicar {circularFields[field].toLowerCase()}
                </label>
                {field === 'segments' ? <>
                  <textarea name={'segments_' + index} className="min-h-16 w-full rounded bg-slate-950 p-2"
                    aria-label="Tramos de la circular" aria-describedby={'segments-format-' + index}
                    value={review.segments} onChange={event => updateCircularReview(index, { segments: event.target.value })} />
                  <p id={'segments-format-' + index} className="text-xs text-slate-300">
                    Formato desde-hasta: importe | sellado | incluido o adicional. Separá tramos con punto y coma.
                  </p>
                </> : <input name={field + '_' + index} aria-label={circularFields[field]} className="w-full rounded bg-slate-950 p-2"
                  type={typeof item[field] === 'number' ? 'number' : 'text'} step={field === 'totalInstallments' ? '1' : '0.01'}
                  value={typeof item[field] === 'number' && Number.isNaN(item[field]) ? '' : item[field] ?? ''} onChange={event => updatePeugeotItem(index, {
                    [field]: typeof item[field] === 'number' ? event.target.valueAsNumber : event.target.value,
                  })} />}
              </div>)}
            </div>
          </fieldset>;
        })}
        <label className="flex gap-2 text-amber-100">
          <input name="reviewed" type="checkbox" checked={peugeotReviewed} onChange={event => setPeugeotReviewed(event.target.checked)} />
          Verifiqué las fechas, las identidades y los campos marcados contra la circular oficial.
        </label>
        <button type="submit" disabled={saving} className="rounded bg-blue-600 px-4 py-2 font-semibold text-white disabled:opacity-50">Guardar borrador</button>
      </>}
    </form>}
    {isManage && !['Renault', 'MG', 'Peugeot'].includes(selectedBrand) && <section className="rounded-xl border border-blue-700/50 bg-gradient-to-br from-blue-950/50 to-slate-900 p-5"><div className="flex items-start gap-3"><div className="rounded-lg bg-blue-500/15 p-2 text-blue-300"><FileUp className="h-5 w-5" /></div><div><h3 className="font-semibold text-slate-100">Borrador desde circular oficial</h3><p className="mt-1 text-xs text-slate-400">Adjuntá la circular y un Excel de carga revisado. No se calculan ni completan importes: cada valor debe copiarse de la fuente y se revisa antes de publicar.</p></div></div><div className="mt-4 grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto_auto]"><label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-dashed border-blue-400/70 bg-blue-500/10 px-3 text-xs font-semibold text-blue-100 hover:bg-blue-500/20"><FileUp className="h-4 w-4" /><span className="truncate">{assistedFiles.length ? `${assistedFiles.length} circular(es) seleccionada(s)` : 'Seleccionar circular(es) oficial(es)'}</span><input type="file" accept=".pdf,.xlsx" multiple onChange={event => setAssistedFiles(Array.from(event.target.files || []))} className="sr-only" /></label><label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-dashed border-blue-400/70 bg-blue-500/10 px-3 text-xs font-semibold text-blue-100 hover:bg-blue-500/20"><FileText className="h-4 w-4" /><span className="truncate">{assistedMapping?.name || 'Excel de carga revisado (.xlsx)'}</span><input type="file" accept=".xlsx" onChange={event => setAssistedMapping(event.target.files?.[0] || null)} className="sr-only" /></label><input type="date" value={effectiveDate} onChange={event => setEffectiveDate(event.target.value)} className="rounded bg-slate-950 px-3 py-2 text-xs text-white"/><input type="number" min="1" value={baseSurcharge} placeholder="Sobrepauta base" onChange={event=>setBaseSurcharge(event.target.value)} className="rounded bg-slate-950 px-3 py-2 text-xs text-white"/><button disabled={saving} onClick={() => void importAssisted()} className="rounded bg-blue-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Crear borrador</button></div><p className="mt-3 text-[11px] text-slate-400">Encabezados requeridos: Modelo, Tipo plan, Cuotas, Valor básico, Cuota pura, Cuota 1 y Tramos. Los tramos se cargan como <code>2-12: 123456; 13-84: 234567</code>; opcionales: Cuota 0 sellado y Entregas pactadas.</p></section>}


    {!visibleOptions.length ? <section className="rounded-xl border border-dashed border-slate-700 bg-slate-900/60 px-6 py-16 text-center">
      <FileText className="mx-auto mb-3 h-9 w-9 text-slate-600" />
      <h3 className="font-semibold text-slate-200">{isManage ? `No hay circulares ${selectedBrand} cargadas` : `No hay listas ${selectedBrand} disponibles para tu estructura`}</h3>
      <p className="mx-auto mt-2 max-w-lg text-sm text-slate-400">{isManage ? 'Elegí otra marca o cargá una nueva circular cuando su importador esté disponible.' : 'La lista aparecerá cuando Gerencia confirme la publicación para tu estructura.'}</p>
    </section> : <>
      <div className="flex gap-2 overflow-x-auto pb-1">{visibleOptions.map(option => {
        const versionId = optionVersionId(option);
        return <button key={option.id} onClick={() => setSelectedVersionId(versionId)} className={`whitespace-nowrap rounded-lg border px-3 py-2 text-xs font-semibold ${selectedVersionId === versionId ? 'border-blue-500 bg-blue-600 text-white' : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'}`}>{option.brand} · {option.effective_date}</button>;
      })}</div>
      {isManage && <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-3"><div className="flex flex-wrap items-center justify-between gap-3"><div><div className="text-sm font-semibold text-slate-200">Historial de listas</div><p className="text-xs text-slate-400">Listas retiradas del circuito comercial.</p></div><div className="flex items-center gap-2"><input type="month" value={historyMonth} onChange={event => setHistoryMonth(event.target.value)} className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white" /><button onClick={() => setShowHistory(current => !current)} className="rounded border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-800">{showHistory ? 'Ocultar' : 'Ver historial'}</button></div></div>{showHistory && <div className="mt-3 flex flex-wrap gap-2">{historyVersions.length ? historyVersions.map(version => <button key={version.id} onClick={() => setSelectedVersionId(version.id)} className={`rounded border px-3 py-2 text-xs ${selectedVersionId === version.id ? 'border-amber-500 bg-amber-500/15 text-amber-100' : 'border-slate-700 text-slate-300 hover:bg-slate-800'}`}>{version.brand} · {version.effective_date}</button>) : <span className="text-xs text-slate-500">No hay listas retiradas para ese período.</span>}</div>}</section>}

      <div className="flex flex-wrap justify-end gap-2">
        {exportOptions && <><button onClick={() => exportPriceListXlsx(exportOptions)} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700"><Download className="h-3.5 w-3.5" />Exportar XLSX</button><button onClick={() => printPriceListPdf(exportOptions)} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700"><Printer className="h-3.5 w-3.5" />Exportar PDF</button></>}
        {isManage && selectedVersion?.status !== 'archived' && <button disabled={saving} onClick={() => { if (window.confirm('La lista se retirará de Gerencia y Supervisión. El historial se conserva. ¿Continuar?')) void runAction(() => archivePriceList(session!.access_token, selectedVersionId), 'Lista retirada del circuito comercial.'); }} className="inline-flex items-center gap-2 rounded-lg border border-rose-800/80 bg-rose-950/30 px-3 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-900/40 disabled:opacity-50"><Archive className="h-3.5 w-3.5" />Retirar lista</button>}
        {isManage && selectedVersion?.status === 'draft' && <button disabled={saving} onClick={() => void runAction(() => publishPriceList(session!.access_token, selectedVersionId), 'Lista publicada para Gerencia.')} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"><Send className="h-3.5 w-3.5" />Publicar para Gerencia</button>}
      </div>

      {managerCanEdit && <section className="rounded-xl border border-blue-800/70 bg-blue-950/30 p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between"><div><div className="flex items-center gap-2 font-semibold text-blue-100"><Users className="h-4 w-4" />Confirmación requerida</div><p className="mt-1 text-xs text-blue-200/75">Confirmá o modificá las tres suscripciones comerciales de tu estructura. No dependen de cuota 1.</p></div>
          <div className="flex flex-wrap gap-2"><button disabled={saving} onClick={() => void runAction(() => saveSubscriptions(session!.access_token, selectedVersionId, selectedItems.map(item => ({ item_id: item.id, normal_1: subscriptionAmount(subscriptions[item.id]?.normal1), normal_3: subscriptionAmount(subscriptions[item.id]?.normal3), ultra: subscriptionAmount(subscriptions[item.id]?.ultra) }))), 'Suscripciones guardadas.')} className="rounded-lg border border-blue-700 px-3 py-2 text-xs font-semibold text-blue-100 hover:bg-blue-900/50">Guardar</button>
          {managerPending && <button disabled={saving} onClick={() => void runAction(() => confirmPriceList(session!.access_token, selectedVersionId), 'Lista confirmada para tus supervisores.')} className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500">Confirmar</button>}</div></div>
      </section>}

      <section tabIndex={0} aria-label="Planes y suscripciones" className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900"><table className="min-w-full text-left text-xs">
        <thead className="border-b border-slate-800 bg-slate-950/70 text-[10px] font-semibold uppercase tracking-wider text-slate-400"><tr>
          <th className="px-4 py-3">Modelo</th><th className="px-4 py-3">Plan</th><th className="px-4 py-3 text-center">Cuotas</th><th className="px-4 py-3 text-right">Valor básico</th><th className="px-4 py-3 text-right">Cuota pura</th>{isRenault && <th className="px-4 py-3 text-right">Cuota 0 · Sellado</th>}
          {isManage && <th className="px-4 py-3 text-right">Cuota 1</th>}<th className="px-4 py-3 text-right">Normal 1</th><th className="px-4 py-3 text-right">Normal 3</th><th className="px-4 py-3 text-right">Ultra</th>
          {installmentHeaders.map(header => <th key={header.key} className="whitespace-nowrap px-4 py-3 text-right">{header.label}</th>)}<th className="px-4 py-3">Entregas pactadas</th>
        </tr></thead>
        <tbody className="divide-y divide-slate-800/80">{selectedItems.map(item => {
          const itemSegments = displaySegments.get(item.id) || new Map<string, number | null>();
          const valuesByColumn = itemSegments;
          const commercial = subscriptions[item.id] || { normal1: String(item.normal_1 ?? item.subscription_normal_1 ?? ''), normal3: String(item.normal_3 ?? item.subscription_normal_3 ?? ''), ultra: String(item.ultra ?? item.subscription_ultra ?? '') };
          return <tr key={item.id} className="hover:bg-slate-800/40"><td className="px-4 py-3 font-semibold text-white">{item.model}</td><td className="px-4 py-3 text-slate-300">{item.plan_type}</td><td className="px-4 py-3 text-center font-mono text-slate-300">{item.total_installments}</td><td className="px-4 py-3 text-right font-mono text-slate-200">{formatARS(Number(item.basic_value))}</td><td className="px-4 py-3 text-right font-mono text-slate-200">{formatARS(Number(item.pure_installment))}</td>{isRenault && <td className="px-4 py-3 text-right font-mono font-semibold text-amber-200">{formatARS(Number(item.upfront_stamp_value || 0))}</td>}
            {isManage && <td className="px-4 py-3 text-right font-mono text-slate-200">{formatARS(Number(item.cuota_1_value))}</td>}
            {(['normal1', 'normal3', 'ultra'] as const).map(key => <td key={key} className="bg-yellow-300 px-4 py-3 text-right font-mono font-bold text-slate-950">{managerCanEdit ? <CurrencyInput value={commercial[key]} onChange={value => setSubscriptions(current => ({ ...current, [item.id]: { ...commercial, [key]: value } }))} className="w-28 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-right font-mono text-slate-100" /> : commercial[key] === '' ? UNREPORTED_SUBSCRIPTION : formatARS(Number(commercial[key]))}</td>)}
            {installmentHeaders.map(header => <td key={header.key} className="px-4 py-3 text-right font-mono text-slate-200">{valuesByColumn.get(header.key) !== null && valuesByColumn.get(header.key) !== undefined ? formatARS(valuesByColumn.get(header.key)!) : '—'}</td>)}
            <td className="max-w-56 px-4 py-3 text-slate-300">{item.delivery_terms || '—'}</td></tr>;
        })}</tbody>
      </table></section>
      {isManage && selectedVersion?.status === 'draft' && <section className="rounded-xl border border-amber-700/60 bg-amber-950/20 p-4"><h3 className="font-semibold text-amber-100">Suscripciones comerciales base</h3><p className="mt-1 text-xs text-amber-200/75">Son importes manuales de la concesionaria; no se calculan desde cuota 1. Completá los tres antes de publicar.</p><div className="mt-3 space-y-2">{selectedItems.map(item => <div key={item.id} className="grid gap-2 rounded border border-slate-800 p-2 md:grid-cols-4"><span className="text-xs text-slate-200">{item.model} · {item.plan_type}</span>{([['n1','Normal 1'],['n3','Normal 3'],['ultra','Ultra']] as const).map(([field,label]) => <label key={field} className="text-[10px] text-slate-400">{label}<CurrencyInput value={officialValues[`${item.id}:${field}`] ?? ''} onChange={value => setOfficialValues(current => ({ ...current, [`${item.id}:${field}`]: value }))} className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white" /></label>)}</div>)}</div><button disabled={saving} onClick={() => void saveOfficial()} className="mt-3 rounded bg-amber-600 px-3 py-2 text-xs font-semibold text-white">Guardar suscripciones base</button></section>}
      {isManage && selectedVersion && data.sources.some(source => source.price_list_version_id === selectedVersion.id && source.issued_on) &&
        <details className="rounded-xl border border-slate-800 bg-slate-900 p-4 text-sm">
          <summary className="cursor-pointer font-medium">Circulares asociadas a la lista</summary>
          <ul className="mt-2 space-y-1 text-slate-300">
            {data.sources.filter(source => source.price_list_version_id === selectedVersion.id).map(source =>
              <li key={source.commercial_document_id}>
                {source.original_filename} · {source.issued_on ? 'Emisión ' + source.issued_on : 'Emisión sin verificar'}
              </li>)}
          </ul>
        </details>}
      {isManage && selectedVersion?.status === 'published_to_managers' && <section className="rounded-xl border border-blue-800/60 bg-blue-950/20 p-4"><h3 className="font-semibold text-blue-100">Nueva actualización</h3><p className="mt-1 text-xs text-blue-200/75">La versión vigente no se edita: elegí los planes afectados y guardá una copia completa en borrador.</p><div className="mt-3 flex flex-wrap gap-3 text-xs text-slate-200"><label>Modalidad <select value={updateMode} onChange={event => setUpdateMode(event.target.value as 'partial' | 'full')} className="ml-2 rounded border border-slate-700 bg-slate-950 px-2 py-1"><option value="partial">Parcial</option><option value="full">Completa</option></select></label>{selectedItems.map(item => <label key={item.id} className="rounded border border-slate-700 px-2 py-1"><input type="checkbox" checked={Boolean(updateItems[item.id])} onChange={event => setUpdateItems(current => ({ ...current, [item.id]: event.target.checked }))} className="mr-1" />{item.model} · {item.plan_type}</label>)}</div><button disabled={saving} onClick={() => void saveUpdateDraft()} className="mt-3 rounded bg-blue-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Guardar borrador completo</button></section>}
      {isManage && selectedVersion?.status === 'draft' && <section className="rounded-xl border border-slate-800 bg-slate-900 p-4"><div className="flex items-center justify-between gap-3"><div><h3 className="font-semibold text-slate-100">Edición posterior</h3><p className="mt-1 text-xs text-slate-400">Corregí importes oficiales y tramos del borrador.</p></div><button onClick={() => setEditingOfficialValues(current => !current)} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700"><Pencil className="h-3.5 w-3.5" />{editingOfficialValues ? 'Cerrar' : 'Editar lista'}</button></div>{editingOfficialValues && <div className="mt-4 space-y-4">{selectedItems.map(item => <div key={item.id} className="rounded-lg border border-slate-800 bg-slate-950/50 p-3"><div className="mb-3 font-semibold text-sm text-white">{item.model} · {item.plan_type}</div><div className="grid gap-2 md:grid-cols-5">{[['basic','Valor básico'],['pure','Cuota pura'],['c0','Cuota 0'],['c1','Cuota 1'],['delivery','Entregas pactadas']].map(([field,label]) => <label key={field} className="text-[10px] uppercase tracking-wide text-slate-400">{label}{field === 'delivery' ? <input type="text" value={officialValues[`${item.id}:${field}`] ?? ''} onChange={event => setOfficialValues(current => ({ ...current, [`${item.id}:${field}`]: event.target.value }))} className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs normal-case text-white" /> : <CurrencyInput value={officialValues[`${item.id}:${field}`] ?? ''} onChange={value => setOfficialValues(current => ({ ...current, [`${item.id}:${field}`]: value }))} className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs normal-case text-white" />}</label>)}</div><div className="mt-3 grid gap-2 md:grid-cols-4">{(data.segments || []).filter(segment => segment.price_list_item_id === item.id).map(segment => <label key={segment.id} className="text-[10px] uppercase tracking-wide text-slate-400">{rangeLabel(segment.installment_from, segment.installment_to)}<CurrencyInput value={officialValues[`${segment.id}:quota`] ?? ''} onChange={value => setOfficialValues(current => ({ ...current, [`${segment.id}:quota`]: value }))} className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white" /></label>)}</div></div>)}<button disabled={saving} onClick={() => void saveOfficial()} className="rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50">Guardar cambios oficiales</button></div>}</section>}
      {data.scope === 'manager' && selectedConfirmation?.status === 'confirmed' && <div className="flex items-center gap-2 text-sm text-emerald-300"><CheckCircle2 className="h-4 w-4" />Lista confirmada para tu estructura.</div>}
    </>}
  </div>;
};
