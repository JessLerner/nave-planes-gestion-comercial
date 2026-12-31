import { ArrowLeft, Check, ClipboardList, Clock, Download, FileText, Upload } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { presentationMinuteFields, presentationCashFields, presentationReplacementFields, presentationFieldChoices, type PresentationManualFields } from '../../types/presentation-document-fields';
import { aggregatePresentationPayments, maxPresentationPayments, presentationReceiptKinds, type PresentationCashPayments as CashPayments, type PresentationPaymentLine, presentationPaymentMethods, presentationPaymentLabels, presentationPaymentCompany, presentationPaymentCompanyFields } from '../../types/presentation-payments';
import { useAuth } from '../../auth/AuthProvider';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { periodState } from '../../utils/operationalCalendar';
import type { ExternalPresentationRow } from '../../types/external-presentations';

type Sale = { client_name?: string; id: string; external_id: string; operation_date: string; brand: string };
type ContractIdentityField = 'contractHolder' | 'contractNumber';
type SalesDetails = { alternatePhone: string; contractPlan: string; groupOrder: string; bonus: string; paymentMethod: string; contractHolder: string; contractNumber: string; cashPayments: CashPayments | null; documentFields?: PresentationManualFields; contractManual?: ContractIdentityField[] };
const cashMethods = presentationPaymentLabels;
const canonicalJson = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const centsFromInput = (value: string) => /^\d{1,11}(?:[.,]\d{1,2})?$/.test(value.trim()) ? Math.round(Number(value.replace(',', '.')) * 100) : null;
const emptyDetails: SalesDetails = { alternatePhone: '', contractPlan: '', groupOrder: '', bonus: '', paymentMethod: '', contractHolder: '', contractNumber: '', cashPayments: null, documentFields: {}, contractManual: [] };
type Minute = { sales_details?: Partial<SalesDetails> | null; sales_method: string | null; sales_minute_revision: number };
type Detail = Sale & Partial<Minute> & { client_name: string; model: string | null; subscription_number: string | null; cash_seller_name?: string | null; has_contract_front?: boolean; confirmed_at?: string | null; document_version?: number; prior_subscription?: string | null; debit?: string | null; draft_status: 'available' | 'linked' | 'unavailable' | 'conflict' };

function useSaleRead<T>(url: string | null, token: string): { data?: T; error?: string } {
  const [result, setResult] = useState<{ url: string; token: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!url) return;
    const route = url;
    const controller = new AbortController();
    async function read() {
      try {
        const response = await fetch(route, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: 'no-store' });
        const payload = await response.json();
        if (!response.ok) throw new Error(response.status === 404 ? 'Venta no disponible.' : payload.message || 'No se pudo consultar la selección.');
        if (!controller.signal.aborted) setResult({ url: route, token, data: 'data' in payload ? payload.data : payload });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ url: route, token, error: error instanceof Error ? error.message : 'Error de consulta.' });
      }
    }
    void read();
    return () => controller.abort();
  }, [url, token]);
  return result?.url === url && result.token === token ? result : {};
}

const endpoint = '/api/presentation-sales';
const clientLabel = (sale: Sale) => sale.client_name?.trim() || 'Cliente sin nombre';

const draftErrors: Record<number, string> = {
  401: 'Tu sesión venció. Volvé a iniciar sesión.',
  403: 'Tu cuenta no tiene permiso para crear el borrador.',
  404: 'La cantada ya no está disponible para vincular.',
  409: 'El Legajo del vínculo existente requiere revisión.',
};

function DossierDownloads({ id, token }: { id: string; token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [issuedNow, setIssuedNow] = useState<string[]>([]);
  const [downloadNotice, setDownloadNotice] = useState('');
  const status = useSaleRead<{ confirmed: boolean; issued: string[]; history?: { kind: 'cash' | 'administrative'; version: number }[] }>(endpoint + '/dossier?' + new URLSearchParams({ id, view: 'status' }), token);
  async function download(kind: 'administrative' | 'cash', version?: number) {
    setBusy(true);
    setError('');
    setDownloadNotice('');
    try {
      const params = new URLSearchParams({ id, kind });
      if (version !== undefined) params.set('version', String(version));
      const response = await fetch(endpoint + '/dossier?' + params, { method: version !== undefined || status.data?.issued.includes(kind) || issuedNow.includes(kind) ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + token } });
      if (!response.ok) throw new Error((await response.json()).message || 'No se pudo generar el expediente.');
      const url = URL.createObjectURL(await response.blob());
      if (version === undefined) setIssuedNow(previous => [...new Set([...previous, kind])]);
      const link = document.createElement('a');
      link.href = url;
      const zip = kind === 'cash' && response.headers.get('Content-Type')?.startsWith('application/zip');
      link.download = zip ? 'expediente-caja.zip' : kind === 'cash' ? 'expediente-caja.pdf' : 'expediente-administrativo.pdf';
      if (version !== undefined) link.download = link.download.replace(/\.(pdf|zip)$/, '-version-' + (version + 1) + '.$1');
      if (zip) setDownloadNotice('El ZIP incluye el expediente de Caja, los comprobantes originales y una copia del expediente con esos comprobantes como adjuntos internos.');
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo generar el expediente.');
    } finally {
      setBusy(false);
    }
  }
  return <div className="mt-2 space-y-2">
    {(['administrative', 'cash'] as const).map(kind => {
      const name = kind === 'cash' ? 'Caja' : 'Administrativo';
      const issued = issuedNow.includes(kind) || Boolean(status.data?.issued.includes(kind));
      const canIssue = status.data?.confirmed;
      return <div key={kind} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 py-2">
        <span>{name}</span>
        {issued || canIssue ? <button type="button" disabled={busy} onClick={() => void download(kind)} className="rounded border border-slate-600 px-2 py-1">
          {issued ? 'Descargar' : 'Generar y descargar'} {name}
        </button> : <span className="text-slate-400">{status.data ? 'Pendiente de confirmación' : status.error || 'Consultando disponibilidad…'}</span>}
      </div>;
    })}
    {Boolean(status.data?.history?.length) && <details className="space-y-2">
      <summary className="cursor-pointer">PDF de versiones anteriores</summary>
      {status.data?.history?.map(item => <button key={item.version + ':' + item.kind} type="button" disabled={busy}
        onClick={() => void download(item.kind, item.version)} className="mr-2 rounded border border-slate-600 px-2 py-1">
        Descargar {item.kind === 'cash' ? 'Caja' : 'Administrativo'} · versión {item.version + 1}
      </button>)}
    </details>}
    {downloadNotice && <p role="status" className="text-slate-300">{downloadNotice}</p>}
    {error && <p role="alert" className="text-amber-200">{error}</p>}
  </div>;
}

function DocumentFields({ fields, values, disabled, showDebitHolder = false, onChange }: {
  fields: typeof presentationMinuteFields | typeof presentationCashFields | typeof presentationReplacementFields;
  values?: PresentationManualFields;
  showDebitHolder?: boolean;
  disabled: boolean;
  onChange: (key: keyof PresentationManualFields, value: string) => void;
}) {
  return <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
    {Object.entries(fields).filter(([key]) => !['paidAmount', 'cashTransferAmount', 'cashInitialSubscription'].includes(key) && (key !== 'debitHolderDiffers' || showDebitHolder) && (!key.startsWith('trade') || values?.usedCar === 'Sí') && !presentationPaymentCompanyFields.some(field => field === key)).map(([key, label]) => {
      const field = key as keyof PresentationManualFields;
      const choices = presentationFieldChoices[key];
      return <label key={key}>{label}
        {choices ? <select className="mt-1 block w-full rounded border border-slate-600 bg-slate-950 p-2"
          value={values?.[field] ?? ''} onChange={event => onChange(field, event.target.value)}>
          <option value="">Pendiente de revisar</option>
          {choices.map(choice => <option key={choice}>{choice}</option>)}
        </select> : <input className="mt-1 block w-full rounded border border-slate-600 bg-slate-950 p-2"
          maxLength={160} value={values?.[field] ?? ''} onChange={event => onChange(field, event.target.value)} />}
      </label>;
    })}
  </fieldset>;
}

function SalesMinuteDraft({ sale, token, initial, onConfirmed }: { sale: Detail; token: string; initial: Minute; onConfirmed: () => void }) {
  const [saved, setSaved] = useState(initial);
  const [method, setMethod] = useState(initial.sales_method ?? '');
  const [details, setDetails] = useState({ ...emptyDetails, ...initial.sales_details });
  const replacement = (sale.document_version ?? 0) > 0;
  const documentBrand = replacement ? details.documentFields?.replacementBrand || sale.brand : sale.brand;
  const changed = method !== saved.sales_method || JSON.stringify(details) !== JSON.stringify({ ...emptyDetails, ...saved.sales_details });
  const [feedback, setFeedback] = useState('');
  const [extracted, setExtracted] = useState<{ identity: Partial<Record<ContractIdentityField, string>>; fields: PresentationManualFields }>({ identity: {}, fields: {} });
  const [saving, setSaving] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [locked, setLocked] = useState(false);
  const [confirmed, setConfirmed] = useState(Boolean(sale.confirmed_at));
  const { activePeriod } = useOperationalCalendar();
  const [frontSaved, setFrontSaved] = useState(Boolean(sale.has_contract_front));
  const [uploads, setUploads] = useState<Record<string, { phase: 'queued' | 'uploading' | 'processing' | 'error'; message?: string; percent?: number; retry?: boolean }>>({});
  const [storedUploads, setStoredUploads] = useState<string[]>([]);
  const [pending, setPending] = useState(0);
  const [panel, setPanel] = useState('ventas');
  const [cashAmounts, setCashAmounts] = useState<string[]>(() => cashMethods.map((_, index) => {
    const value = initial.sales_details?.cashPayments?.amounts[index];
    return value == null ? '' : (value / 100).toFixed(2);
  }));
  const [multiplePayments, setMultiplePayments] = useState(Boolean(initial.sales_details?.cashPayments?.lines?.length));
  const [paymentLines, setPaymentLines] = useState<{ method: string; amount: string }[]>(() =>
    initial.sales_details?.cashPayments?.lines?.map(line => ({ method: line.method, amount: (line.amount / 100).toFixed(2) })) ?? []);
  const initialPaymentIndex = presentationPaymentMethods.findIndex(method => method === details.paymentMethod);
  const inferredPayment = cashAmounts.filter(Boolean).length === 1 ? cashAmounts.findIndex(Boolean) : -1;
  const selectedPayment = initialPaymentIndex >= 0 ? initialPaymentIndex : inferredPayment;
  const [cashProblem, setCashProblem] = useState('');
  const [cashDirty, setCashDirty] = useState(false);
  const [mercadoPagoFunding, setMercadoPagoFunding] = useState<NonNullable<CashPayments['mercadoPagoFunding']> | ''>(
    initial.sales_details?.cashPayments?.mercadoPagoFunding ?? '',
  );

  function reviewCashPayments() {
    const lines = multiplePayments ? paymentLines.flatMap(line => {
      const method = presentationPaymentMethods.find(option => option === line.method);
      const amount = centsFromInput(line.amount);
      return method && amount ? [{ method, amount }] : [];
    }) : undefined;
    if (lines && (lines.length < 2 || lines.length !== paymentLines.length)) {
      setCashProblem('Completá el medio y el importe acreditado de cada pago.');
      return;
    }
    const amounts = lines ? aggregatePresentationPayments(lines) : cashAmounts.map(centsFromInput);
    const total = amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0);
    if (!Number.isSafeInteger(total) || !total || (!lines && (selectedPayment < 0 || cashAmounts.some((value, index) => value.trim() && !amounts[index])))) {
      setCashProblem('Elegí el medio y completá el importe según el comprobante revisado.');
      return;
    }
    if (amounts[3] && !mercadoPagoFunding) {
      setCashProblem('Indicá, según el comprobante revisado, si Mercado Pago se abonó con tarjeta.');
      return;
    }
    setCashDirty(false);
    setCashProblem('Importe acreditado. Guardá el borrador para conservarlo.');
    setDetails(previous => ({ ...previous, paymentMethod: lines ? 'multiple' : presentationPaymentMethods[selectedPayment], cashPayments: {
      amounts, reviewedTotal: total, ...(lines ? { lines } : {}),
      ...(amounts[3] && mercadoPagoFunding ? { mercadoPagoFunding } : {}),
    } }));
  }
  const revisionRef = useRef(initial.sales_minute_revision);
  const inFlight = useRef<AbortController | null>(null);
  const contractRead = useRef<AbortController | null>(null);
  const writes = useRef(Promise.resolve());
  const pendingCount = useRef(0);
  const activeSlots = useRef(new Set<string>());
  const failedFiles = useRef(new Map<string, { file: File; target: string | null }>());
  const blocked = useRef(Boolean(sale.confirmed_at));
  const savedRef = useRef(initial);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; inFlight.current?.abort(); contractRead.current?.abort(); };
  }, []);

  function enqueue(run: () => Promise<void>) {
    setPending(++pendingCount.current);
    const execute = async () => {
      try { if (mounted.current) await run(); }
      finally {
        pendingCount.current--;
        if (mounted.current) setPending(pendingCount.current);
      }
    };
    writes.current = writes.current.then(execute, execute);
  }

  function lock() {
    blocked.current = true;
    setLocked(true);
  }

  function acceptRevision(revision: number) {
    revisionRef.current = revision;
    savedRef.current = { ...savedRef.current, sales_minute_revision: revision };
    setSaved(savedRef.current);
  }

  async function refreshRevision(signal: AbortSignal) {
    const response = await fetch(endpoint + '?id=' + encodeURIComponent(sale.id), {
      headers: { Authorization: 'Bearer ' + token }, signal,
    });
    const { data }: { data?: Detail } = await response.json().catch(() => ({}));
    if (response.ok && data?.id === sale.id && data.confirmed_at) {
      blocked.current = true;
      setConfirmed(true);
      throw new Error('La presentación ya fue confirmada.');
    }
    if (!response.ok || data?.id !== sale.id || data.draft_status !== 'linked' || typeof data.sales_minute_revision !== 'number') {
      if (response.ok || [401, 403, 404].includes(response.status)) lock();
      throw new Error('No se pudo verificar la revisión vigente del borrador.');
    }
    const before = savedRef.current;
    const sameFields = data.sales_method === before.sales_method && Object.keys(emptyDetails).every(key => {
      const field = key as keyof SalesDetails;
      return canonicalJson(data.sales_details?.[field] ?? emptyDetails[field]) === canonicalJson(before.sales_details?.[field] ?? emptyDetails[field]);
    });
    if (!sameFields) {
      lock();
      throw new Error('La minuta cambió en otra sesión. Volvé a abrir el borrador antes de guardar o adjuntar.');
    }
    acceptRevision(data.sales_minute_revision);
    setFrontSaved(Boolean(data.has_contract_front));
    setDocumentVersion(value => value + 1);
  }

  const documentsUrl = endpoint + '/documents?id=' + encodeURIComponent(sale.id);
  const [documentVersion, setDocumentVersion] = useState(0);
  const documents = useSaleRead<{ kinds: string[] }>(documentsUrl + '&v=' + documentVersion, token);
  const debit = sale.debit?.trim().normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase();
  const debitHolder = details.documentFields?.debitHolderDiffers;
  const debitHolderDni = debit === 'no' || (debit === 'si' && debitHolder === 'No') ? false
    : debit === 'si' && debitHolder === 'Sí' ? true : null;
  const slots = [
    { kind: 'contract', label: 'Suscripción (PDF)', applicable: true },
    { kind: 'dni_front', label: 'DNI frente', applicable: true },
    { kind: 'dni_back', label: 'DNI dorso', applicable: true },
    { kind: 'debit_authorization', label: 'Medio de pago adherido al débito', applicable: debit === 'si' ? true : debit === 'no' ? false : null },
    { kind: 'secured_delivery', label: 'Entrega asegurada', applicable: true },
    { kind: 'payment_card', label: 'Tarjeta con la que pagó', applicable: details.cashPayments?.amounts[0] ||
      details.cashPayments?.mercadoPagoFunding === 'card' ? true : details.cashPayments ? false : null },
    { kind: 'debit_holder_front', label: 'DNI frente del titular del débito', applicable: debitHolderDni },
    { kind: 'debit_holder_back', label: 'DNI dorso del titular del débito', applicable: debitHolderDni },
    { kind: 'debit_payment_proof', label: 'Constancia CBU o tarjeta adherida', applicable: debit === 'si' ? true : debit === 'no' ? false : null },
    { kind: 'used_car_registration', label: 'Cédula del usado', applicable: details.documentFields?.usedCar === 'Sí' ? true : false },
    { kind: 'cash_holder_front', label: 'DNI frente del titular del medio de pago', applicable: details.documentFields?.paymentHolderDiffers === 'Sí' ? true : false },
    { kind: 'cash_holder_back', label: 'DNI dorso del titular del medio de pago', applicable: details.documentFields?.paymentHolderDiffers === 'Sí' ? true : false },
    { kind: 'email_confirmation', label: 'Confirmación del mail', applicable: true },
    ...(details.cashPayments?.lines ? details.cashPayments.lines.filter(line => line.method !== 'efectivo').map((line, index) => ({
      kind: presentationReceiptKinds[index], label: 'Comprobante ' + (index + 1) + ' · ' + cashMethods[presentationPaymentMethods.indexOf(line.method)], applicable: true,
    })) : [{ kind: 'payment_receipt', label: 'Comprobante de pago o transferencia', applicable: details.paymentMethod === 'efectivo' ? false : details.paymentMethod ? true : null }]),
  ];
  const receiptConfigurationChanged = cashDirty || canonicalJson(details.cashPayments?.lines?.map(line => line.method)) !==
    canonicalJson(saved.sales_details?.cashPayments?.lines?.map(line => line.method));
  const receiptMappingLocked = Boolean(!replacement && saved.sales_details?.cashPayments?.lines &&
    presentationReceiptKinds.some(kind => documents.data?.kinds.includes(kind) || storedUploads.includes(kind) || activeSlots.current.has(kind)));
  const stored = (kind: string) => kind === 'contract' ? frontSaved : (storedUploads.includes(kind) || Boolean(documents.data?.kinds?.includes(kind)));
  const queuedFiles = Object.values(uploads).filter(upload => upload.phase === 'queued').length;
  const activeFiles = Object.values(uploads).filter(upload => upload.phase === 'uploading' || upload.phase === 'processing').length;
  const required = slots.filter(slot => slot.applicable === true);
  const missing = required.filter(slot => !stored(slot.kind));
  const progress = required.length ? Math.round(100 * (required.length - missing.length) / required.length) : 0;
  const readinessKnown = Boolean(documents.data) && !documents.error && slots.every(slot => slot.applicable !== null);
  const documentationComplete = readinessKnown && progress === 100;
  const showDocumentationComplete = documentationComplete && queuedFiles + activeFiles === 0;
  const ready = readinessKnown && missing.length === 0 && (!replacement || Boolean(saved.sales_details?.documentFields?.replacementSubscription?.trim())) && Boolean(saved.sales_method) && Boolean(saved.sales_details?.contractHolder && saved.sales_details?.contractNumber &&
    saved.sales_details.cashPayments && saved.sales_details.documentFields?.usedCar && saved.sales_details.documentFields?.paymentHolderDiffers) && !changed;
  const status = confirmed ? 'Confirmada en NAVE.Plan' : ready ? 'Lista para confirmar' : readinessKnown && missing.length ? 'Incompleta' : 'En preparación';

  async function confirm() {
    if (inFlight.current || pendingCount.current || blocked.current || !ready) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setSaving(true);
    setFeedback('');
    try {
      const response = await fetch(endpoint + '/confirm', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationId: sale.id, revision: revisionRef.current }),
        signal: controller.signal,
      });
      const result = await response.json();
      if (!response.ok) {
        if ([401, 403, 409].includes(response.status)) lock();
        throw new Error(result.message || 'No se pudo confirmar la presentación.');
      }
      blocked.current = true;
      setConfirmed(true);
      setFeedback('Confirmación interna registrada. Los PDF y el envío se gestionan por separado.');
      onConfirmed();
    } catch (error) {
      if (!controller.signal.aborted) setFeedback(error instanceof Error ? error.message : 'No se pudo confirmar la presentación.');
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  function queueDocument(file: File, kind: string, retry = false) {
    if (activeSlots.current.has(kind) || blocked.current || inFlight.current && !pendingCount.current) return;
    if (!retry) failedFiles.current.delete(kind);
    activeSlots.current.add(kind);
    setUploads(previous => ({ ...previous, [kind]: { phase: 'queued' } }));
    enqueue(async () => {
      try { await handleFront(file, kind, retry); }
      finally { activeSlots.current.delete(kind); }
    });
  }

  async function handleFront(file: File | undefined, kind: string, retry = false) {
    const controller = new AbortController();
    const url = kind === 'contract' ? endpoint + '/contract-front?id=' + encodeURIComponent(sale.id)
      : documentsUrl + '&kind=' + encodeURIComponent(kind);
    const authorization = { Authorization: 'Bearer ' + token };
    const readTarget = () => fetch(url, { headers: authorization, signal: controller.signal });
    if (file) inFlight.current = controller;
    let target: string | null | undefined;
    let retryAllowed = true;
    const setUploadPhase = (phase: 'uploading' | 'processing', percent?: number) => {
      if (mounted.current && !controller.signal.aborted) {
        setUploads(previous => ({ ...previous, [kind]: { phase, percent } }));
      }
    };
    async function fingerprint() {
      const response = await readTarget();
      if (response.status === 404) return 'missing';
      if (!response.ok) return null;
      const hash = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
      return (response.headers.get('Content-Type') ?? '') + ':' + Array.from(new Uint8Array(hash)).join(',');
    }
    try {
      if (!file) {
        const response = await readTarget();
        if (!response.ok) throw new Error('No se pudo recuperar el documento.');
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        link.href = url;
        link.download = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'documento.pdf';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return;
      }
      if (blocked.current) throw new Error('El borrador ya no admite cambios en esta sesión.');
      setUploadPhase('uploading');
      target = retry ? failedFiles.current.get(kind)?.target : await fingerprint();
      if (retry && (target == null || target !== await fingerprint())) {
        retryAllowed = false;
        throw new Error('El archivo guardado cambió o no se pudo verificar. Revisalo antes de elegir un reemplazo.');
      }
      const extension = file.name.split('.').at(-1)?.toLowerCase();
      const mime = file.type && file.type !== 'application/octet-stream' ? file.type
        : extension === 'pdf' ? 'application/pdf' : extension === 'png' ? 'image/png'
        : extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : '';
      const upload = () => new Promise<Response>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const signal = controller.signal;
        if (signal.aborted) { reject(signal.reason); return; }
        xhr.open('PUT', url);
        xhr.setRequestHeader('Authorization', authorization.Authorization);
        xhr.setRequestHeader('Content-Type', kind === 'contract' ? 'application/pdf' : mime);
        xhr.setRequestHeader('If-Match', '"' + revisionRef.current + '"');
        const abort = () => xhr.abort();
        const clearAbort = () => signal.removeEventListener('abort', abort);
        signal.addEventListener('abort', abort, { once: true });
        xhr.upload.onprogress = event => setUploadPhase('uploading',
          event.lengthComputable && event.total ? Math.round(100 * event.loaded / event.total) : undefined);
        xhr.upload.onload = () => setUploadPhase('processing');
        xhr.onload = () => {
          clearAbort();
          resolve(new Response(xhr.responseText, { status: xhr.status }));
        };
        xhr.onerror = () => { clearAbort(); reject(new Error('No se pudo confirmar la carga. Revisá la conexión y reintentá.')); };
        xhr.onabort = () => { clearAbort(); reject(signal.reason); };
        try { xhr.send(file); }
        catch (error) { clearAbort(); reject(error); }
      });
      let response = await upload();
      if (response.status === 409) {
        await refreshRevision(controller.signal);
        // Only retry an empty slot. A concurrent replacement must be reviewed explicitly.
        if (target !== 'missing' || (await readTarget()).status !== 404) {
          retryAllowed = false;
          throw new Error('Hay un archivo guardado. Revisalo antes de volver a elegir un reemplazo.');
        }
        response = await upload();
        if (response.status === 409) {
          await refreshRevision(controller.signal);
          throw new Error('El borrador volvió a cambiar. Seleccioná este archivo para reintentar.');
        }
      }
      if (!response.ok) {
        if ([401, 403, 404].includes(response.status)) lock();
        const { message } = await response.json().catch(() => ({}));
        throw new Error(message || 'No se pudo procesar el archivo.');
      }
      const { revision } = await response.json();
      if (controller.signal.aborted) return;
      acceptRevision(revision);
      failedFiles.current.delete(kind);
      if (kind === 'contract') {
        setFrontSaved(true);
        void readContractIdentity(true);
      } else setStoredUploads(previous => [...new Set([...previous, kind])]);
      setUploads(previous => {
        const next = { ...previous };
        delete next[kind];
        return next;
      });
    } catch (error) {
      if (mounted.current && !controller.signal.aborted) {
        const message = error instanceof Error ? error.message : 'Error al recuperar el documento.';
        if (file) {
          const canRetry = retryAllowed && target != null && !blocked.current;
          if (canRetry && target != null) failedFiles.current.set(kind, { file, target });
          else failedFiles.current.delete(kind);
          setUploads(previous => ({ ...previous, [kind]: { phase: 'error', message, retry: canRetry } }));
        } else setFeedback(message);
      }
    } finally {
      if (file) inFlight.current = null;
    }
  }

  async function readContractIdentity(justSaved = false) {
    if (locked || confirmed || (!justSaved && !frontSaved)) return;
    contractRead.current?.abort();
    const controller = new AbortController();
    contractRead.current = controller;
    setExtracting(true);
    try {
      const response = await fetch(endpoint + '/contract-front?id=' + encodeURIComponent(sale.id), {
        headers: { Authorization: 'Bearer ' + token }, signal: controller.signal,
      });
      if (!response.ok) throw new Error('No se pudo leer el frente.');
      const [pdf, worker, extractor] = await Promise.all([
        import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url'), import('./extractorContrato.mjs'),
      ]);
      pdf.GlobalWorkerOptions.workerSrc = worker.default;
      const brand = documentBrand.trim().replace(/^Leapmotors$/i, 'Leapmotor');
      const result = await extractor.extraerContrato(brand, await response.arrayBuffer(), pdf.getDocument);
      if (controller.signal.aborted || contractRead.current !== controller) return;
      const data = result.datos as Record<string, string | undefined>;
      const fields: PresentationManualFields = {};
      const mapping = {
        modelo: 'savingsModel', domicilio: 'address', localidad: 'city', provincia: 'province',
        codigoPostal: 'postalCode', nacimiento: 'birthDate', cuilCuit: 'taxId',
        celular: 'contractPhone', email: 'email1', financiacion: 'financing',
      } as const;
      for (const [origin, key] of Object.entries(mapping)) {
        const value = data[origin]?.trim();
        if (value && value.length <= 160 && !/[\x00-\x1f\x7f]/.test(value)) fields[key] = value;
      }
      const consumer = presentationFieldChoices.consumer.find(option =>
        option.toLocaleLowerCase('es') === data.condicionIva?.trim().toLocaleLowerCase('es'));
      if (consumer) fields.consumer = consumer;
      const identity: Partial<Record<ContractIdentityField, string>> = {};
      if (data.titular && data.titular.length <= 120) identity.contractHolder = data.titular;
      if (data.solicitud && data.solicitud.length <= 48) identity.contractNumber = data.solicitud;
      setExtracted({ identity, fields });
      setDetails(previous => ({
        ...previous,
        contractHolder: previous.contractHolder || (previous.contractManual?.includes('contractHolder') ? '' : identity.contractHolder ?? ''),
        contractNumber: previous.contractNumber || (previous.contractManual?.includes('contractNumber') ? '' : identity.contractNumber ?? ''),
        documentFields: { ...fields, ...previous.documentFields },
      }));
      const recognized = Object.keys(identity).length + Object.keys(fields).length;
      setFeedback(result.estado === 'manual'
        ? 'Renault requiere completar los datos del contrato manualmente.'
        : data.condicionIva && !consumer ? 'La condición fiscal del frente no coincide con las opciones de la minuta. Revisala manualmente antes de guardar.'
          : recognized ? 'Revisá las sugerencias del frente y guardá el borrador. Los campos sin sugerencia se completan manualmente.'
          : result.estado === 'sin_capa_texto' ? 'El frente no tiene texto digital legible. Completá los campos manualmente.'
            : result.estado === 'formato_no_soportado' ? 'La marca todavía no tiene un formato de extracción configurado. Completá los campos manualmente.'
              : 'El frente tiene texto, pero su diseño no coincide con un formato validado. Completá los campos manualmente.');
    } catch {
      if (!controller.signal.aborted) setFeedback('No se pudo extraer la identidad del frente. Completala manualmente.');
    } finally {
      if (contractRead.current === controller) {
        contractRead.current = null;
        if (!controller.signal.aborted) setExtracting(false);
      }
    }
  }

  const normalizeForComparison = (value: string) => value.normalize('NFD').replace(/\p{Mark}/gu, '')
    .toLocaleLowerCase('es').replace(/[^a-z0-9]/g, '');
  const differences = [
    ...Object.entries(extracted.identity).filter(([key, value]) =>
      normalizeForComparison(details[key as ContractIdentityField]) !== normalizeForComparison(value))
      .map(([key]) => key === 'contractHolder' ? 'Titular' : 'Solicitud'),
    ...Object.entries(extracted.fields).filter(([key, value]) =>
      normalizeForComparison(details.documentFields?.[key as keyof PresentationManualFields] ?? '') !== normalizeForComparison(value))
      .map(([key]) => presentationMinuteFields[key as keyof typeof presentationMinuteFields]),
  ];
  const titularDifferent = extracted.identity.contractHolder && sale.client_name &&
    normalizeForComparison(extracted.identity.contractHolder) !== normalizeForComparison(sale.client_name);

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked.current || saving || !method || !changed) return;
    if (cashDirty) { setCashProblem('Conciliá los importes de Caja antes de guardar.'); return; }
    setSaving(true);
    setFeedback(pendingCount.current ? 'Guardado en cola.' : 'Guardando minuta…');
    enqueue(async () => {
      const controller = new AbortController();
      inFlight.current = controller;
      try {
        if (blocked.current) throw new Error('El borrador ya no admite cambios en esta sesión.');
        const write = () => fetch(endpoint, {
          method: 'PATCH',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ operationId: sale.id, salesMethod: method, revision: revisionRef.current, salesDetails: details }),
          signal: controller.signal,
        });
        let response = await write();
        if (response.status === 409) {
          await refreshRevision(controller.signal);
          response = await write();
          if (response.status === 409) {
            await refreshRevision(controller.signal);
            throw new Error('El borrador volvió a cambiar. Volvé a guardar para reintentar.');
          }
        }
        if (!response.ok) {
          if ([401, 403, 404].includes(response.status)) lock();
          const { message } = await response.json().catch(() => ({}));
          throw new Error(message || draftErrors[response.status] || 'No se pudo guardar la minuta. Volvé a intentar.');
        }
        const { data }: { data: Minute & { receipts_cleared?: boolean } } = await response.json();
        if (controller.signal.aborted) return;
        revisionRef.current = data.sales_minute_revision;
        savedRef.current = data;
        setSaved(data);
        setDetails(current => current === details ? { ...emptyDetails, ...data.sales_details } : current);
        if (data.receipts_cleared) {
          setStoredUploads(previous => previous.filter(kind => !presentationReceiptKinds.includes(kind)));
          setDocumentVersion(value => value + 1);
          setFeedback('Minuta guardada. Volvé a adjuntar los comprobantes para estos medios de pago.');
        } else setFeedback('Minuta guardada.');
      } catch (error) {
        if (!controller.signal.aborted) setFeedback(error instanceof Error ? error.message : 'No se pudo confirmar el guardado de la minuta.');
      } finally {
        inFlight.current = null;
        if (!controller.signal.aborted) setSaving(false);
      }
    });
  }

  return <form method="post" action={endpoint} aria-labelledby="sales-minute-title" className="space-y-5" onSubmit={save}>
    <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-700 bg-slate-900 p-4">
      <h4 className="font-semibold">Documentación</h4>
      {documents.data ? <>
        <span className="text-slate-300">{required.length - missing.length} de {required.length} requisitos aplicables cargados</span>
        <progress aria-label="Progreso documental" className={'h-3 min-w-24 flex-1 ' + (documentationComplete ? 'accent-emerald-500' : 'accent-blue-500')} max={100} value={progress} />
        <strong>{progress}%</strong>
        <span>{queuedFiles} archivos en cola · {activeFiles} en procesamiento</span>
        <span className={showDocumentationComplete ? 'text-emerald-300' : 'text-slate-300'}>
          {showDocumentationComplete ? 'Documentación completa' : 'Podés continuar completando el expediente'}
        </span>
        {pending > 0 && <span role="status">{pending} {pending === 1 ? 'escritura pendiente' : 'escrituras pendientes'}</span>}
      </> : <span role="status">{documents.error || 'Consultando archivos guardados…'}</span>}
      <span className={confirmed || ready ? 'rounded-full bg-emerald-950 px-3 py-1 text-emerald-200' : 'rounded-full bg-blue-950 px-3 py-1 text-blue-200'}>{status}</span>
    </div>
    <div className="grid gap-4 xl:grid-cols-2">
      <section className="min-w-0 rounded-xl border border-slate-700 bg-slate-900 p-3">
        <div role="group" aria-label="Formularios" className="mb-4 grid grid-cols-2 gap-1">
          { [['ventas', 'Minuta de Ventas'], ['caja', 'Planilla de Caja']].map(([key, label]) =>
            <button type="button" key={key} aria-pressed={panel === key} onClick={() => setPanel(key)}
              className={'rounded-lg border px-2 py-2 text-sm ' + (panel === key ? 'border-blue-500 bg-blue-600 text-white' : 'border-slate-700 bg-slate-800 text-slate-200')}>{label}</button>)}
        </div>
        {panel === 'caja' && <section className="space-y-3 rounded-lg border border-slate-800 p-3" aria-label="Datos de la Planilla de Caja">
          <h4 className="font-semibold">Planilla de Caja</h4>
          <dl className="grid gap-3 sm:grid-cols-2">
            {([
              ['Empresa', 'NAVE.PLAN'],
              ['Suscripción', replacement ? details.documentFields?.replacementSubscription : sale.subscription_number],
              ['Cliente', replacement ? details.documentFields?.replacementClient : sale.client_name],
              ['Marca de suscripción', documentBrand],
              ['Vendedor', sale.cash_seller_name],
            ] as const).map(([label, value]) => <div key={label}>
              <dt className="text-xs text-slate-400">{label}</dt>
              <dd className="font-medium">{value?.trim() || 'Pendiente'}</dd>
            </div>)}
          </dl>
          <fieldset disabled={confirmed} className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-2 font-semibold">Importes de comprobantes revisados</legend>
            <label className="flex items-center gap-2 sm:col-span-2">
              <input type="checkbox" checked={multiplePayments} disabled={receiptMappingLocked} onChange={event => {
                const checked = event.target.checked;
                setMultiplePayments(checked);
                if (checked && !paymentLines.length) setPaymentLines([
                  { method: selectedPayment >= 0 ? presentationPaymentMethods[selectedPayment] : '', amount: cashAmounts[selectedPayment] ?? '' },
                  { method: '', amount: '' },
                ]);
                setCashDirty(true);
                setCashProblem('');
              }} /> Tengo más de un comprobante de pago
            </label>
            {multiplePayments && <div className="space-y-2 sm:col-span-2">
              {replacement && <p className="text-sm text-slate-300">Si cambiás los medios de pago o su orden, volvé a adjuntar los comprobantes de esta versión.</p>}
              {receiptMappingLocked && <p className="text-sm text-slate-300">Los medios ya asociados a comprobantes se conservan. Podés corregir sus importes o agregar otro pago.</p>}
              {paymentLines.map((line, index) => <div key={index} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                <label>Medio de pago {index + 1}
                  <select value={line.method} disabled={receiptMappingLocked && index < (saved.sales_details?.cashPayments?.lines?.length ?? 0)} className="mt-1 block w-full rounded border border-slate-600 bg-slate-950 p-2" onChange={event => {
                    const method = event.target.value;
                    setPaymentLines(previous => previous.map((item, row) => row === index ? { ...item, method } : item));
                    setCashDirty(true);
                  }}><option value="">Seleccionar</option>
                    {cashMethods.map((label, methodIndex) => <option key={label} value={presentationPaymentMethods[methodIndex]}>{label}</option>)}
                  </select>
                  {line.method && <small className="text-slate-400">Empresa de pago: {presentationPaymentCompany(documentBrand, line.method) ?? 'Pendiente'}</small>}
                </label>
                <label>Importe acreditado {index + 1}
                  <input inputMode="decimal" value={line.amount} className="mt-1 block w-full rounded border border-slate-600 bg-slate-950 p-2" onChange={event => {
                    const amount = event.target.value;
                    setPaymentLines(previous => previous.map((item, row) => row === index ? { ...item, amount } : item));
                    setCashDirty(true);
                  }} />
                </label>
                {paymentLines.length > 2 && (!receiptMappingLocked || index >= (saved.sales_details?.cashPayments?.lines?.length ?? 0)) && <button type="button" className="self-end rounded border border-slate-600 p-2" onClick={() => {
                  setPaymentLines(previous => previous.filter((_, row) => row !== index));
                  setCashDirty(true);
                }}>Quitar pago {index + 1}</button>}
              </div>)}
              {paymentLines.length < maxPresentationPayments && <button type="button" className="rounded border border-slate-600 p-2" onClick={() => {
                setPaymentLines(previous => [...previous, { method: '', amount: '' }]);
                setCashDirty(true);
              }}>Agregar otro pago</button>}
            </div>}
            {!multiplePayments && <label>Medio de pago
              <select className="mt-1 block w-full rounded border border-slate-600 bg-slate-950 p-2"
                value={selectedPayment < 0 ? '' : presentationPaymentMethods[selectedPayment]} onChange={event => {
                  const index = presentationPaymentMethods.findIndex(value => value === event.target.value);
                  setDetails(previous => ({ ...previous, paymentMethod: event.target.value }));
                  setCashAmounts(previous => previous.map((value, row) => row === index ? value : ''));
                  setMercadoPagoFunding('');
                  setCashDirty(true);
                  setCashProblem('');
                }}>
                <option value="">Seleccionar</option>
                {cashMethods.map((name, index) => <option key={name} value={presentationPaymentMethods[index]}>{name}</option>)}
              </select>
            </label>}
            {!multiplePayments && selectedPayment >= 0 && <p>Empresa de pago: {presentationPaymentCompany(documentBrand, presentationPaymentMethods[selectedPayment]) ?? 'Pendiente'}</p>}
            {cashMethods.map((name, index) => !multiplePayments && index === selectedPayment && <label key={name}>Importe acreditado · {name}
              <input type="text" inputMode="decimal" className="mt-1 block w-full rounded border border-slate-600 bg-slate-950 p-2"
                value={cashAmounts[index]} onChange={event => {
                  const value = event.target.value;
                  setCashAmounts(previous => previous.map((amount, row) => row === index ? value : amount));
                  if (index === 3) setMercadoPagoFunding('');
                  setCashDirty(true);
                  setCashProblem('');
                }} />
            </label>)}
            {(multiplePayments ? paymentLines.some(line => line.method === 'mercado_pago' && centsFromInput(line.amount)) : Boolean(centsFromInput(cashAmounts[3]))) && <label>Mercado Pago según el comprobante revisado
              <select className="mt-1 block w-full rounded border border-slate-600 bg-slate-950 p-2"
                value={mercadoPagoFunding} onChange={event => {
                  const value = event.target.value;
                  setMercadoPagoFunding(value === 'card' || value === 'without_card' ? value : '');
                  setCashDirty(true);
                  setCashProblem('');
                }}>
                <option value="">Pendiente de acreditar</option>
                <option value="card">Con tarjeta</option>
                <option value="without_card">Sin tarjeta</option>
              </select>
            </label>}
            <button type="button" onClick={reviewCashPayments} className="self-end rounded border border-slate-600 p-2">Conciliar importes</button>
          </fieldset>
          <DocumentFields fields={presentationCashFields} values={details.documentFields} disabled={confirmed}
            onChange={(field, value) => setDetails(previous => ({ ...previous, documentFields: { ...previous.documentFields, [field]: value } }))} />
          {replacement && <fieldset disabled={confirmed} className="grid gap-3 sm:grid-cols-2">
            <label>Importe del traspaso de cash acreditado
              <input inputMode="decimal" className="mt-1 block w-full rounded border border-slate-600 bg-slate-950 p-2"
                value={details.documentFields?.cashTransferAmount ?? ''} onChange={event => {
                  const cashTransferAmount = event.target.value;
                  setDetails(previous => ({ ...previous, documentFields: { ...previous.documentFields, cashTransferAmount } }));
                }} />
            </label>
            <label>SX inicial del traspaso
              <input readOnly className="mt-1 block w-full rounded border border-slate-600 bg-slate-900 p-2" value={sale.prior_subscription ?? ''} />
            </label>
          </fieldset>}
          {(cashProblem || cashDirty) && <p role="status">{cashProblem || 'Hay importes sin conciliar.'}</p>}
          <p className="text-slate-300">El importe acreditado se usa en Caja y en la Minuta.</p>
        </section>}
        <div hidden={panel !== 'ventas'} className="space-y-3 rounded-lg border border-slate-800 p-3">

    <h4 id="sales-minute-title" className="font-semibold">Minuta de Ventas · Borrador de revisión</h4>
    {replacement && <section className="space-y-2 rounded border border-slate-700 p-3">
      <h5 className="font-semibold">Versión documental {(sale.document_version ?? 0) + 1}</h5>
      <DocumentFields fields={presentationReplacementFields} values={details.documentFields} disabled={confirmed}
        onChange={(field, value) => setDetails(previous => ({ ...previous, documentFields: { ...previous.documentFields, [field]: value } }))} />
    </section>}
    <details className="rounded border border-slate-700 p-3">
      <summary className="cursor-pointer font-medium">Datos adicionales para el expediente</summary>
      <DocumentFields fields={presentationMinuteFields} showDebitHolder={debit === 'si'} values={details.documentFields} disabled={confirmed}
        onChange={(field, value) => setDetails(previous => ({ ...previous, documentFields: { ...previous.documentFields, [field]: value } }))} />
    </details>
    <dl className="grid gap-2 sm:grid-cols-2">
      <div><dt>Fecha de la cantada</dt><dd>{sale.operation_date.slice(0, 10)}</dd></div>
      <div><dt>Cliente de la cantada</dt><dd>{sale.client_name}</dd></div>
      <div><dt>Marca</dt><dd>{sale.brand}</dd></div>
      <div><dt>Modelo</dt><dd>{sale.model ?? 'Pendiente de confirmar'}</dd></div>
    </dl>
    <label htmlFor="sales-minute-method" className="block">Forma de venta</label>
    <select id="sales-minute-method" name="salesMethod" required disabled={confirmed} value={method}
      onChange={event => { setMethod(event.target.value); setFeedback(''); }}
      className="rounded border border-slate-600 bg-slate-900 p-2 text-white">
      <option value="" disabled>Seleccioná la forma confirmada</option>
      <option value="telefonica">Telefónica</option>
      <option value="presencial">Presencial</option>
      <option value="hogar">Hogar</option>
    </select>
    <fieldset disabled={confirmed} className="grid gap-3 sm:grid-cols-2">
      <label>Teléfono alternativo
        <input className="mt-1 block w-full rounded-md border border-slate-600 bg-slate-950 px-3 py-2 text-white" type="tel" maxLength={40} value={details.alternatePhone}
          onChange={event => setDetails({ ...details, alternatePhone: event.target.value })} />
      </label>
      <label>Plan
        <select className="block rounded bg-slate-900 p-2" value={details.contractPlan}
          onChange={event => {
            const contractPlan = event.target.value;
            setDetails({ ...details, contractPlan, groupOrder: !contractPlan || contractPlan === 'no_aplica' ? '' : details.groupOrder });
          }}>
          <option value="">Seleccionar</option>
          <option value="subite">Subite</option>
          <option value="reencauce">Reencauce</option>
          <option value="volver_ahorro">Volver al Ahorro</option>
          <option value="no_aplica">No aplica</option>
        </select>
      </label>
      {details.contractPlan && details.contractPlan !== 'no_aplica' && <label>Grupo y orden
        <input className="block rounded bg-slate-900 p-2" type="text" maxLength={40} value={details.groupOrder}
          onChange={event => setDetails({ ...details, groupOrder: event.target.value })} />
      </label>}
      <label>Bonificación
        <select className="block rounded bg-slate-900 p-2" value={details.bonus}
          onChange={event => setDetails({ ...details, bonus: event.target.value })}>
          <option value="">Seleccionar</option>
          <option value="chequera">Chequera de beneficios oficial</option>
          <option value="patentamiento_8">Patentamiento 8%</option>
          <option value="sin_bonificaciones">Sin bonificaciones</option>
        </select>
      </label>
      <p>Monto abonado: {details.cashPayments ? new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(details.cashPayments.reviewedTotal / 100) : 'Pendiente en Planilla de Caja'}</p>
      <label>Titular del contrato
        <input className="mt-1 block w-full rounded-md border border-slate-600 bg-slate-950 px-3 py-2" maxLength={120} value={details.contractHolder}
          onChange={event => { const value = event.target.value; setDetails(previous => ({ ...previous, contractHolder: value, contractManual: [...new Set<ContractIdentityField>([...previous.contractManual ?? [], 'contractHolder'])] })); }} />
      </label>
      <label>Número del contrato o solicitud
        <input className="mt-1 block w-full rounded-md border border-slate-600 bg-slate-950 px-3 py-2" maxLength={48} value={details.contractNumber}
          onChange={event => { const value = event.target.value; setDetails(previous => ({ ...previous, contractNumber: value, contractManual: [...new Set<ContractIdentityField>([...previous.contractManual ?? [], 'contractNumber'])] })); }} />
      </label>
      {titularDifferent && <p role="status" className="text-amber-200">El titular del frente difiere del cliente de la cantada. Revisá la identidad antes de confirmar.</p>}
      {differences.length > 0 && <p role="status" className="text-amber-200">Se conservaron los datos del borrador. Revisá las diferencias del frente en {differences.join(', ')}.</p>}
      {frontSaved && <button type="button" disabled={saving || extracting} onClick={() => void readContractIdentity()} className="rounded border border-slate-600 px-3 py-2 disabled:opacity-50">{extracting ? 'Extrayendo datos…' : 'Extraer datos del contrato'}</button>}
    </fieldset>
    <button type="submit" disabled={saving || locked || confirmed || !method || !changed}
      className="rounded bg-blue-700 px-4 py-2 text-white focus-visible:outline focus-visible:outline-blue-300 disabled:opacity-60">
      {saving ? 'Guardando minuta…' : 'Guardar minuta'}
    </button>
        </div>
      </section>
      <section className="min-w-0 overflow-hidden rounded-xl border border-slate-700 bg-slate-900">
        <h4 className="flex items-center gap-2 border-b border-slate-700 p-4 text-base font-semibold"><ClipboardList size={18} /> Documentación</h4>
        <ul className="divide-y divide-slate-800">
          {slots.map(({ kind, label, applicable }) => {
            const loaded = stored(kind);
            const upload = uploads[kind];
            const error = upload?.message;
            const busy = Boolean(upload && upload.phase !== 'error');
            const isContract = kind === 'contract';
            const status = error ? 'Error' : upload?.phase === 'queued' ? 'En cola'
              : upload?.phase === 'uploading' ? 'Cargando' : upload?.phase === 'processing' ? 'Procesando' : applicable === false ? 'No aplica' : loaded ? 'Cargado'
              : !documents.data ? 'Sin verificar' : applicable === null ? 'Por determinar' : 'Pendiente';
            return <li key={kind} className="flex flex-wrap items-center gap-2 px-4 py-3">
              <FileText size={18} className="shrink-0 text-blue-300" />
              <div className="min-w-32 flex-1">
                <p className="font-medium">{label}</p>
                {loaded && isContract && <small className="text-slate-400">Primera página guardada</small>}
                {busy && upload?.phase !== 'queued' && <progress aria-label={(upload?.phase === 'processing' ? 'Procesando ' : 'Cargando ') + label} value={upload?.percent} max={100} className="block h-2 w-full accent-blue-500" />}
                {error && <p role="alert" className="mt-1 break-words text-xs text-rose-300">{error}</p>}
              </div>
              <span className={'inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs ' + (
                error ? 'bg-rose-950 text-rose-200' : status === 'Cargado' ? 'bg-emerald-950 text-emerald-200'
                  : upload?.phase === 'queued' || status === 'No aplica' ? 'bg-slate-800 text-slate-300'
                  : busy ? 'bg-blue-950 text-blue-200' : 'bg-amber-950 text-amber-200')}>
                {upload?.phase === 'queued' && <Clock size={12} />} {status}
                {upload?.percent !== undefined && ' ' + upload.percent + '%'}
              </span>
              {upload?.retry && !locked && !confirmed && <button type="button" aria-label={'Reintentar ' + label}
                className="rounded-md border border-blue-500 px-2 py-1 text-blue-200"
                onClick={() => {
                  const failure = failedFiles.current.get(kind);
                  if (failure) queueDocument(failure.file, kind, true);
                }}>Reintentar</button>}
              {loaded && <button type="button" aria-label={'Ver ' + label}
                onClick={() => void handleFront(undefined, kind)}
                className="flex items-center gap-1 rounded-md border border-slate-600 px-2 py-1"><Download size={14} /> Ver</button>}
              {applicable === true && !confirmed && !locked && <label className={'relative flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 focus-within:ring-2 focus-within:ring-blue-300 ' + (loaded ? 'border border-slate-600' : 'bg-blue-600 text-white')}>
                <Upload size={14} /> {loaded ? 'Reemplazar' : 'Cargar'}
                <input aria-label={(loaded ? 'Reemplazar ' : 'Cargar ') + label} className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-wait" type="file" disabled={busy || (presentationReceiptKinds.includes(kind) && receiptConfigurationChanged)}
                  accept={isContract ? 'application/pdf,.pdf' : 'application/pdf,image/png,image/jpeg'}
                  onChange={event => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (file) queueDocument(file, kind);
                  }} />
              </label>}
            </li>;
          })}
        </ul>
      </section>
    </div>
    <div className="grid gap-4 rounded-xl border border-slate-700 bg-slate-900 p-4 lg:grid-cols-[1fr_1fr_auto]">
      <section className="rounded-lg border border-slate-700 p-3">
        <h4 className="font-semibold">Requisitos pendientes</h4>
        {documents.data ? <>
          <p className="mt-1 text-lg font-semibold text-amber-200">{missing.length} faltantes</p>
          <ul className="list-disc pl-5 text-slate-300">{missing.map(slot => <li key={slot.kind}>{slot.label}</li>)}</ul>
          {slots.some(slot => slot.applicable === null) && <p className="text-slate-400">Falta confirmar las condiciones de pago o débito.</p>}
        </> : <p className="text-slate-400">Pendiente de comprobar archivos guardados.</p>}
      </section>
      <section className="rounded-lg border border-slate-700 p-3">
        <h4 className="font-semibold">Expedientes</h4>
        <DossierDownloads key={sale.id + ':' + confirmed} id={sale.id} token={token} />
      </section>
      <div className="flex flex-col gap-2">
        <button type="submit" disabled={saving || locked || confirmed || !method || !changed}
          className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white disabled:opacity-50">Guardar borrador</button>
        {!activePeriod && !confirmed && <p role="status" className="text-slate-300">No hay un período comercial vigente para confirmar.</p>}
        <button type="button" disabled={!activePeriod || pending > 0 || saving || locked || confirmed || !ready} onClick={() => void confirm()}
          className="flex items-center justify-center gap-2 rounded-lg border border-slate-600 px-4 py-2 text-white disabled:opacity-50"><Check size={16} /> Confirmar en NAVE.Plan</button>
      </div>
      <p role="status" className="lg:col-span-3">{feedback || (saved.sales_minute_revision > 0 ? 'Revisión guardada.' : '')}</p>
    </div>
  </form>;
}

function DraftLink({ sale, token, onConfirmed }: { sale: Detail; token: string; onConfirmed: () => void }) {
  const [status, setStatus] = useState(sale.draft_status);
  const [cashSeller, setCashSeller] = useState(sale.cash_seller_name ?? null);
  const [minute, setMinute] = useState<Minute>({
    sales_method: sale.sales_method ?? null,
    sales_details: sale.sales_details,
    sales_minute_revision: sale.sales_minute_revision ?? 0,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => () => inFlight.current?.abort(), []);

  async function createDraft() {
    if (inFlight.current || status !== 'available') return;
    const controller = new AbortController();
    inFlight.current = controller;
    setPending(true);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationId: sale.id }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const message = draftErrors[response.status];
        if (message) setStatus('unavailable');
        setError(message || 'No se pudo guardar el borrador. Volvé a intentar.');
        return;
      }
      const { data }: { data: Minute } = await response.json();
      if (controller.signal.aborted) return;
      setMinute(data);
      setStatus('linked');
    } catch {
      if (!controller.signal.aborted) setError('No se pudo confirmar el borrador. Volvé a intentar.');
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <div className="mt-4 space-y-2">
    {status === 'available' && <p className="text-slate-300">Sin iniciar</p>}
    {status === 'available' && <button type="button" disabled={pending} onClick={() => void createDraft()}
      className="rounded bg-blue-700 px-4 py-2 text-white hover:bg-blue-600 focus-visible:outline focus-visible:outline-blue-300 disabled:opacity-60">
      {pending ? 'Guardando borrador…' : 'Crear borrador'}
    </button>}
    <div role="status">
      {status === 'linked' && 'Borrador vinculado a la cantada.'}
      {status === 'conflict' && 'El Legajo del vínculo existente requiere revisión.'}
      {status === 'unavailable' && !error && 'La cantada requiere un Legajo activo para crear el borrador.'}
      {error}
    </div>
    {status === 'linked' && cashSeller && <p className="text-slate-300">Vendedor del Legajo vinculado: {cashSeller}</p>}
    {status === 'linked' && <SalesMinuteDraft sale={{ ...sale, cash_seller_name: cashSeller }} token={token} initial={minute} onConfirmed={onConfirmed} />}
  </div>;
}

function SaleDetail({ id, token, onConfirmed }: { id: string; token: string; onConfirmed: () => void }) {
  const { data, error } = useSaleRead<Detail>(endpoint + '?id=' + encodeURIComponent(id), token);
  if (!data) return <p role="status">{error || 'Cargando detalle…'}</p>;
  return <section aria-label="Detalle de la cantada" className="space-y-4">
    <dl className="grid gap-3 rounded-xl border border-slate-700 bg-slate-900 p-4 sm:grid-cols-3 xl:grid-cols-6">
      {[
        ['Cliente', clientLabel(data)], ['Marca', data.brand], ['Modelo', data.model],
        ['Suscripción', data.subscription_number], ['Vendedor', data.cash_seller_name],
        ['Fecha de la cantada', data.operation_date.slice(0, 10)],
      ].map(([label, value]) => <div key={label}><dt className="text-xs text-slate-400">{label}</dt><dd className="font-semibold">{value || 'Pendiente'}</dd></div>)}
    </dl>
    <DraftLink sale={data} token={token} onConfirmed={onConfirmed} />
  </section>;
}

export function SaleOptions({ rows, search, select }: { rows: Sale[]; search: string; select: (id: string) => void }) {
  const term = search.trim().toLocaleLowerCase();
  const matches = rows.filter(row => [clientLabel(row), row.brand, row.operation_date.slice(0, 10)].some(value => value.toLocaleLowerCase().includes(term)));
  if (!rows.length) return <p role="status">No hay borradores en tu equipo. Iniciá uno desde OP Cantadas.</p>;
  if (!matches.length) return <p role="status">Sin coincidencias para la búsqueda.</p>;
  return <ul className="max-h-72 overflow-y-auto divide-y divide-slate-700">{matches.map(row =>
    <li key={row.id}><button type="button" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-left hover:border-blue-500 hover:bg-slate-800" onClick={() => select(row.id)}>
      {clientLabel(row)} · {row.brand} · {row.operation_date.slice(0, 10)}
    </button></li>)}</ul>;
}

function Selector({ token, initialId, onBack }: { token: string; initialId?: string; onBack?: () => void }) {
  const [refresh, setRefresh] = useState(0);
  const { selected, today, version, loading, error: calendarError } = useOperationalCalendar();
  const period = selected?.id;
  const editablePeriod = selected && periodState(selected, today) === 'open';
  const datedUrl = (view: string) => period ? endpoint + '?' + new URLSearchParams({ view, period,
    v: `${selected.start}/${selected.end}/${version}/${refresh}` }) : null;
  const { data, error } = useSaleRead<Sale[]>(period ? endpoint + '?view=drafts&v=' + refresh : null, token);
  const confirmed = useSaleRead<Array<{ id: string; client_name: string; brand: string; confirmed_at: string; sales_minute_revision: number; supervisor_can_open: boolean }>>(datedUrl('confirmed'), token);
  const external = useSaleRead<ExternalPresentationRow[] | null>(datedUrl('external'), token);
  const [search, setSearch] = useState('');
  const [target, setTarget] = useState<{ id: string; period?: string }>({ id: initialId ?? '' });
  const id = !target.period || target.period === period ? target.id : '';
  const setId = (id: string) => setTarget({ id });
  const [replace, setReplace] = useState<{ id: string; sales_minute_revision: number; period: string }>();
  const replacingCurrentPeriod = editablePeriod && replace?.period === period ? replace : undefined;
  const [replacementError, setReplacementError] = useState('');
  const [replacing, setReplacing] = useState(false);
  async function startReplacement() {
    if (!replacingCurrentPeriod || replacing) return;
    setReplacing(true);
    setReplacementError('');
    try {
      const response = await fetch(endpoint + '/replacement', { method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationId: replacingCurrentPeriod.id, revision: replacingCurrentPeriod.sales_minute_revision }),
      });
      if (!response.ok) throw new Error((await response.json()).message || 'No se pudo iniciar el reemplazo.');
      setId(replacingCurrentPeriod.id);
      setReplace(undefined);
      setRefresh(value => value + 1);
    } catch (error) {
      setReplacementError(error instanceof Error ? error.message : 'No se pudo iniciar el reemplazo.');
    } finally { setReplacing(false); }
  }
  return <section className="space-y-4 text-sm text-slate-100">
    <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
    <h2 className="flex items-center gap-2 text-xl font-semibold"><FileText size={22} /> Presentaciones</h2>
    {onBack && <button type="button" onClick={onBack} className="flex items-center gap-2 rounded-lg border border-slate-600 bg-slate-900 px-3 py-2">
      <ArrowLeft size={16} /> Volver a operaciones
    </button>}
    </header>
    {!period && <p role="status">{loading ? 'Consultando períodos comerciales…' : calendarError || 'No hay un período comercial vigente. Elegí uno en Calendario operativo.'}</p>}
    {period && <details open={!initialId} className="space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
    <summary className="cursor-pointer font-semibold">Borradores pendientes · todos los períodos</summary>
    <label className="block">Buscar por cliente, marca o fecha
      <input type="search" value={search} onChange={event => { setSearch(event.target.value); setId(''); }}
        className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 p-2" />
    </label>
    {data ? <SaleOptions rows={data} search={search} select={setId} /> : <p role="status">{error || 'Cargando ventas…'}</p>}
    </details>}
    {period && <details className="space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
      <summary className="cursor-pointer font-semibold">Confirmadas en NAVE.Plan</summary>
      {confirmed.error && <p role="status">{confirmed.error}</p>}
      {!confirmed.data && !confirmed.error && <p role="status">Consultando confirmadas…</p>}
      {confirmed.data?.length === 0 && <p>No hay presentaciones confirmadas para este período en tu equipo.</p>}
      {confirmed.data && <ul className="max-h-72 overflow-y-auto divide-y divide-slate-700">
        {confirmed.data.map(sale => {
          const label = `${sale.client_name} · ${sale.brand} · ${new Date(sale.confirmed_at).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' })}`;
          return <li key={sale.id} className="flex items-center gap-3 py-2">
            {sale.supervisor_can_open ? <button type="button" className="w-full text-left hover:text-blue-200"
              onClick={() => setTarget({ id: sale.id, period })}>{label}</button> : <span>{label}</span>}
            {editablePeriod && sale.supervisor_can_open && <button type="button" className="rounded border border-slate-600 px-3 py-1"
              onClick={() => { setReplacementError(''); setReplace({ ...sale, period }); }}>Reemplazar</button>}
          </li>;
        })}
      </ul>}
    </details>}
    {external.data && <details className="space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
      <summary className="cursor-pointer font-semibold">Presentadas externas</summary>
      {!external.data.length && <p>No hay presentaciones externas para este período en tu equipo.</p>}
      {external.data.some(row => !row.external_presented_at) && <p className="text-slate-300">Las externas sin fecha se muestran para seguimiento y quedan fuera de los resultados del período.</p>}
      <ul className="divide-y divide-slate-700">
        {external.data.map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div>
            <p>{row.client_name} · {row.brand} · SX {row.subscription_number}</p>
            <p className="text-slate-300">{row.scoring_status ? 'Scoring: ' + row.scoring_status : 'Resultado de Scoring no disponible'} · {row.external_presented_at ?? 'Fecha de presentación externa no informada'}</p>
          </div>
        </li>)}
      </ul>
    </details>}
    {replacingCurrentPeriod && <section className="space-y-2 rounded border border-slate-600 p-3" aria-label="Confirmar reemplazo documental">
      <p>Se abrirá una versión editable de la misma operación. Los archivos emitidos de la versión anterior quedarán en el historial.</p>
      <div className="flex gap-2">
        <button type="button" disabled={replacing} onClick={() => setReplace(undefined)}>Cancelar</button>
        <button type="button" disabled={replacing} onClick={() => void startReplacement()} className="rounded bg-blue-600 px-3 py-1">Iniciar reemplazo</button>
      </div>
      {replacementError && <p role="alert">{replacementError}</p>}
    </section>}
    {id && <SaleDetail key={id + ':' + refresh} id={id} token={token} onConfirmed={() => setRefresh(value => value + 1)} />}
  </section>;
}

export function PresentationSaleSelector({ initialId, onBack }: { initialId?: string; onBack?: () => void }) {
  const { session } = useAuth();
  return session ? <Selector key={session.user.id} token={session.access_token} initialId={initialId} onBack={onBack} /> : null;
}


type ManagementRow = {
  replacement_pending?: boolean;
  id: string;
  client_name: string;
  subscription_number: string | null;
  brand: string;
  model: string | null;
  seller_name: string | null;
  supervisor_name: string | null;
  confirmed_at: string;
  sales_minute_revision: number;
};

function ManagementPresentationList({ token }: { token: string }) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [returning, setReturning] = useState<ManagementRow | null>(null);
  const [returnBusy, setReturnBusy] = useState(false);
  const [returnError, setReturnError] = useState('');
  const [returnNotice, setReturnNotice] = useState('');
  const returnInFlight = useRef(false);
  const { selected, today } = useOperationalCalendar();
  const params = new URLSearchParams({ view: 'management-confirmed', period: selected?.id ?? '', q: query, page: String(page), refresh: String(refresh) });
  const { data, error } = useSaleRead<{ rows: ManagementRow[]; more: boolean; canReturn?: boolean }>(endpoint + '?' + params, token);

  async function returnToDraft(row: ManagementRow) {
    if (returnInFlight.current) return;
    returnInFlight.current = true;
    setReturnBusy(true);
    setReturnError('');
    try {
      const response = await fetch(endpoint + '/return-to-draft', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationId: row.id, revision: row.sales_minute_revision }),
      });
      if (!response.ok) throw new Error((await response.json()).message || 'No se pudo volver a Cantadas.');
      setReturning(null);
      setReturnNotice('La operación volvió a Cantadas. Supervisión puede editar el borrador y volver a confirmarlo.');
      setPage(0);
      setRefresh(value => value + 1);
    } catch (error) {
      setReturnError(error instanceof Error ? error.message : 'No se pudo volver a Cantadas.');
    } finally {
      returnInFlight.current = false;
      setReturnBusy(false);
    }
  }
  return <section className="space-y-4 text-sm text-slate-100">
    <header className="rounded-xl border border-slate-700 bg-slate-900 p-4">
      <h2 className="flex items-center gap-2 text-xl font-semibold"><FileText size={22} /> Presentaciones confirmadas</h2>
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        setPage(0);
        setQuery(search.trim());
      }}>
        <label className="min-w-52 flex-1">Buscar por SX, cliente, vendedor, supervisor, marca o modelo
          <input type="search" value={search} maxLength={100} onChange={event => setSearch(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2" />
        </label>
        <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white">Buscar</button>
      </form>
    </header>
    {returnNotice && <p role="status" className="rounded-lg border border-emerald-700 bg-emerald-950 p-3">{returnNotice}</p>}
    {returning && <section role="alertdialog" aria-labelledby="return-draft-title" aria-describedby="return-draft-description"
      className="space-y-3 rounded-xl border border-amber-700 bg-slate-900 p-4">
      <h3 id="return-draft-title" className="font-semibold">Quitar de Presentadas y volver a Cantadas</h3>
      <p id="return-draft-description">La operación de {returning.client_name} volverá a Cantadas. Se conservarán los adjuntos y la confirmación anterior en el historial.</p>
      {returnError && <p role="alert" className="text-rose-200">{returnError}</p>}
      <div className="flex gap-2">
        <button type="button" autoFocus disabled={returnBusy} onClick={() => setReturning(null)}
          className="rounded border border-slate-600 px-3 py-2">Cancelar</button>
        <button type="button" disabled={returnBusy} onClick={() => void returnToDraft(returning)}
          className="rounded bg-amber-700 px-3 py-2 font-semibold disabled:opacity-50">
          {returnBusy ? 'Guardando…' : 'Confirmar vuelta a Cantadas'}
        </button>
      </div>
    </section>}
    <div className="overflow-x-auto rounded-xl border border-slate-700 bg-slate-900">
      {error && <p className="p-4 text-rose-200" role="alert">{error}</p>}
      {!error && !data && <p className="p-4" role="status">Consultando presentaciones…</p>}
      {data && !data.rows.length && <p className="p-4 text-slate-300">No hay presentaciones confirmadas para esta búsqueda.</p>}
      {Boolean(data?.rows.length) && <table className="w-full text-left" aria-label="Presentaciones confirmadas">
        <thead className="border-b border-slate-700 text-slate-300"><tr>
          {['SX', 'Cliente', 'Marca y modelo', 'Vendedor', 'Confirmó (Supervisión)', 'Confirmada', 'Expedientes'].map(title =>
            <th key={title} scope="col" className="p-3">{title}</th>)}
        </tr></thead>
        <tbody className="divide-y divide-slate-800">{data?.rows.map(row => <tr key={row.id}>
          <td className="p-3">{row.subscription_number || '—'}</td>
          <th scope="row" className="p-3 font-semibold">{row.client_name}</th>
          <td className="p-3">{[row.brand, row.model].filter(Boolean).join(' · ')}</td>
          <td className="p-3">{row.seller_name || '—'}</td>
          <td className="p-3">{row.supervisor_name || '—'}</td>
          <td className="p-3">{new Date(row.confirmed_at).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' })}</td>
          <td className="p-3">
            <DossierDownloads id={row.id} token={token} />
            {data?.canReturn && selected && periodState(selected, today) === 'open' && !row.replacement_pending && <button type="button" disabled={returnBusy || Boolean(returning)}
              className="mt-2 rounded border border-amber-700 px-2 py-1 text-amber-200 disabled:opacity-50"
              onClick={() => { setReturning(row); setReturnError(''); setReturnNotice(''); }}>
              Quitar de Presentadas / Volver a Cantadas
            </button>}
          </td>
        </tr>)}</tbody>
      </table>}
    </div>
    {(page > 0 || data?.more) && <nav className="flex items-center justify-end gap-3" aria-label="Páginas de presentaciones">
      <button type="button" disabled={page === 0 || !data} onClick={() => setPage(value => value - 1)} className="rounded border border-slate-600 px-3 py-1 disabled:opacity-50">Anterior</button>
      <span>Página {page + 1}</span>
      <button type="button" disabled={!data?.more} onClick={() => setPage(value => value + 1)} className="rounded border border-slate-600 px-3 py-1 disabled:opacity-50">Siguiente</button>
    </nav>}
  </section>;
}

export function PresentationManagementList() {
  const { session } = useAuth();
  const { selected, loading, error, version } = useOperationalCalendar();
  if (!session) return null;
  if (!selected) return <p role="status" className="text-sm text-slate-300">
    {loading ? 'Consultando períodos comerciales…' : error || 'No hay un período comercial vigente. Elegí uno en Calendario operativo.'}
  </p>;
  return <ManagementPresentationList key={`${session.user.id}/${selected.id}/${selected.start}/${selected.end}/${version}`} token={session.access_token} />;
}
