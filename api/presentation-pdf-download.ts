import { PDFDocument } from 'pdf-lib';
import { composeAdministrativeDossier, composeCashDossier, dossierPdfError, loadDossierPdf, UnreadableDossierPdf, type RenderedAttachment } from './lib/presentation-dossiers';
import { presentationReceiptKinds, type PresentationPaymentLine } from '../src/types/presentation-payments';
import { cashTotalInCents, fillTemplate, MissingPresentationFields, type PresentationTemplate } from './lib/presentation-template-pdf';

export type PrivatePresentationTemplates = {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown> } | null>;
};

export async function readAdministrativeTemplate(storage: PrivatePresentationTemplates): Promise<{
  template: PresentationTemplate;
  required: string[];
  optional: string[];
} | null> {
  const [manifest, pdf] = await Promise.all([
    storage.get('rev17/v1/administrative.json'),
    storage.get('rev17/v1/sales-minute.pdf'),
  ]);
  if (!manifest || !pdf) return null;
  const value = await manifest.json() as {
    approvedForGeneration?: boolean; fields?: PresentationTemplate['fields']; required?: string[]; optional?: string[];
  } | null;
  const known = new Set(['debit_authorization', 'secured_delivery', 'dni_front', 'dni_back',
    'email_confirmation', 'debit_holder_front', 'debit_holder_back', 'debit_payment_proof', 'used_car_registration']);
  if (value?.approvedForGeneration !== true || !value.fields || typeof value.fields !== 'object' || Array.isArray(value.fields) ||
      !Array.isArray(value.required) || !Array.isArray(value.optional)) return null;
  const kinds = [...value.required, ...value.optional];
  if (new Set(kinds).size !== kinds.length || !kinds.every(kind => known.has(kind)) ||
      !['dni_front', 'dni_back', 'secured_delivery'].every(kind => value.required!.includes(kind))) return null;
  if (value.fields.supervisor?.required !== true) return null;
  if (!Object.values(value.fields).every(field => typeof field?.name === 'string' && typeof field.required === 'boolean')) return null;
  return { template: { pdf: new Uint8Array(await pdf.arrayBuffer()), fields: value.fields },
    required: value.required, optional: value.optional };
}

export function debitRequiredDocuments(debit: string, holderDiffers?: string) {
  if (debit !== 'si') return [];
  return ['debit_authorization', 'debit_payment_proof',
    ...(holderDiffers === 'Sí' ? ['debit_holder_front', 'debit_holder_back'] : [])];
}

export async function renderAdministrative(snapshot: {
  contractFront: Uint8Array;
  documents: ReadonlyMap<string, RenderedAttachment>;
  values: Record<string, string | null>;
  debit: string;
  debitHolderDiffers?: string;
  usedCar?: string;
}, config: NonNullable<Awaited<ReturnType<typeof readAdministrativeTemplate>>>) {
  const required = new Set(config.required);
  for (const kind of ['debit_holder_front', 'debit_holder_back', 'debit_authorization', 'debit_payment_proof', 'used_car_registration']) required.delete(kind);
  if (!['Sí', 'No'].includes(snapshot.usedCar ?? '')) throw new MissingPresentationFields(['Acreditar si entrega auto usado']);
  if (snapshot.debit === 'si') {
    if (!['Sí', 'No'].includes(snapshot.debitHolderDiffers ?? '')) {
      throw new MissingPresentationFields(['Acreditar titular del débito automático']);
    }
    for (const kind of debitRequiredDocuments(snapshot.debit, snapshot.debitHolderDiffers)) required.add(kind);
  }
  if (snapshot.usedCar === 'Sí') required.add('used_car_registration');
  const missing = [...required].filter(kind => !snapshot.documents.has(kind));
  if (missing.length) throw new MissingPresentationFields(missing);
  const canonicalOrder = ['debit_authorization', 'secured_delivery', 'dni_front', 'dni_back',
    'debit_holder_front', 'debit_holder_back', 'debit_payment_proof', 'used_car_registration', 'email_confirmation'];
  const selected = new Set([...required, ...config.optional]);
  if (snapshot.debit === 'no') for (const kind of ['debit_authorization', 'debit_holder_front', 'debit_holder_back', 'debit_payment_proof']) selected.delete(kind);
  if (snapshot.debitHolderDiffers === 'No') for (const kind of ['debit_holder_front', 'debit_holder_back']) selected.delete(kind);
  if (snapshot.usedCar === 'No') selected.delete('used_car_registration');
  const attachments = canonicalOrder.flatMap(kind => {
    const attachment = snapshot.documents.get(kind);
    return selected.has(kind) && attachment ? [attachment] : [];
  });
  const minute = await fillTemplate(config.template, snapshot.values);
  return composeAdministrativeDossier(minute, snapshot.contractFront, attachments);
}

export async function readCashTemplate(storage: PrivatePresentationTemplates): Promise<PresentationTemplate | null> {
  const [manifest, pdf] = await Promise.all([
    storage.get('rev17/v1/cash.json'),
    storage.get('rev17/v1/cash-sheet.pdf'),
  ]);
  if (!manifest || !pdf) return null;
  const value = await manifest.json() as { approvedForGeneration?: boolean; fields?: PresentationTemplate['fields'] } | null;
  if (value?.approvedForGeneration !== true || !value.fields || typeof value.fields !== 'object' || Array.isArray(value.fields)) return null;
  const required = ['supervisor', 'saleDate', 'seller', 'subscription', 'client', 'brand', 'cashTotal',
    'paymentAmountC14', 'paymentAmountC15', 'paymentAmountC16', 'paymentAmountC17'];
  if (!required.every(key => typeof value.fields?.[key]?.name === 'string') ||
      !Object.values(value.fields).every(field => typeof field?.name === 'string' && typeof field.required === 'boolean')) return null;
  return { pdf: new Uint8Array(await pdf.arrayBuffer()), fields: value.fields };
}

export function cashRequiredDocuments(amounts: readonly (number | null)[], mercadoPagoFunding?: 'card' | 'without_card', differentPaymentHolder = false, lines?: readonly PresentationPaymentLine[]) {
  const [lapos, , transfer, mercadoPago] = amounts;
  if (mercadoPago && !mercadoPagoFunding) throw new MissingPresentationFields(['Acreditar si Mercado Pago se abonó con tarjeta según el comprobante revisado']);
  return [
    ...(lines ? presentationReceiptKinds.slice(0, lines.filter(line => line.method !== 'efectivo').length)
      : lapos || transfer || mercadoPago ? ['payment_receipt'] : []),
    ...(lapos || (mercadoPago && mercadoPagoFunding === 'card') ? ['payment_card'] : []),
    ...(differentPaymentHolder ? ['cash_holder_front', 'cash_holder_back'] : []),
  ];
}

export async function renderCash(snapshot: {
  contractFront: Uint8Array;
  documents: ReadonlyMap<string, RenderedAttachment>;
  values: Record<string, string | null>;
  amounts: readonly (number | null)[];
  lines?: readonly PresentationPaymentLine[];
  cashTransferAmount?: string;
  differentPaymentHolder: boolean;
  mercadoPagoFunding?: 'card' | 'without_card';
}, template: PresentationTemplate) {
  const kinds = cashRequiredDocuments(snapshot.amounts, snapshot.mercadoPagoFunding, snapshot.differentPaymentHolder, snapshot.lines);
  const missing = kinds.filter(kind => !snapshot.documents.has(kind));
  if (!snapshot.contractFront.length) missing.unshift('contractFront');
  if (missing.length) throw new MissingPresentationFields(missing);
  const protectedReceipts = new Map<string, Uint8Array>();
  for (const kind of kinds) {
    const file = snapshot.documents.get(kind);
    if (file?.type !== 'application/pdf') continue;
    try { await loadDossierPdf(file.bytes); }
    catch (error) {
      if (!(error instanceof UnreadableDossierPdf)) throw error;
      if (error.reason === 'protected' && presentationReceiptKinds.includes(kind)) {
        protectedReceipts.set(kind, file.bytes);
        continue;
      }
      const label = kind.startsWith('payment_receipt') ? 'Comprobante de pago'
        : kind === 'payment_card' ? 'Tarjeta con la que pagó' : 'DNI del titular del medio de pago';
      throw new MissingPresentationFields([dossierPdfError(label, error)]);
    }
  }
  const rawTransfer = snapshot.cashTransferAmount?.trim() ?? '';
  const transfer = rawTransfer ? Math.round(Number(rawTransfer.replace(',', '.')) * 100) : null;
  if (rawTransfer && (!/^\d{1,11}(?:[.,]\d{1,2})?$/.test(rawTransfer) || !Number.isSafeInteger(transfer))) {
    throw new MissingPresentationFields(['Revisá el importe acreditado del traspaso de cash']);
  }
  const paymentRows = [...snapshot.amounts, transfer];
  const number = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const form = await fillTemplate(template, {
    ...snapshot.values,
    ...Object.fromEntries(snapshot.amounts.map((amount, index) => [
      'paymentAmountC' + (14 + index), amount === null ? null : number.format(amount / 100),
    ])),
    cashTransferAmount: transfer === null ? null : number.format(transfer / 100),
    cashTotal: number.format(cashTotalInCents(paymentRows) / 100),
  });
  const attachments = kinds.flatMap(kind => {
    const attachment = snapshot.documents.get(kind);
    return attachment && !protectedReceipts.has(kind) ? [attachment] : [];
  });
  const standard = await composeCashDossier(form, attachments, snapshot.contractFront);
  if (!protectedReceipts.size) return standard;

  const complete = await PDFDocument.load(standard, { updateMetadata: false });
  const { default: JSZip } = await import('jszip');
  const archive = new JSZip();
  archive.file('expediente-caja.pdf', standard);
  for (const [kind, bytes] of protectedReceipts) {
    const name = kind.replace('payment_receipt', 'comprobante-pago').replace(/_/g, '-') + '-original.pdf';
    archive.file(name, bytes);
    // Embedded files are stored byte-for-byte. Their internal PDF protection is preserved.
    await complete.attach(bytes, name, { mimeType: 'application/pdf', description: 'Comprobante original' });
  }
  archive.file('expediente-caja-con-adjuntos.pdf', await complete.save());
  return archive.generateAsync({ type: 'uint8array', compression: 'STORE' });
}
