import { PDFDocument } from 'pdf-lib';
import { composePresentationDossiers, type RenderedAttachment } from './presentation-dossiers';

export type FieldValues = Readonly<Record<string, string | null | undefined>>;

export type PresentationTemplate = {
  pdf: Uint8Array;
  // The private, approved template manifest maps business keys to real AcroForm names.
  fields: Readonly<Record<string, { name: string; required: boolean }>>;
};

export class MissingPresentationFields extends Error {
  constructor(readonly fields: string[]) {
    super('Faltan datos obligatorios para generar el expediente.');
  }
}

export async function fillTemplate(template: PresentationTemplate, values: FieldValues) {
  const entries = Object.entries(template.fields);
  if (!entries.length) throw new Error('La plantilla no tiene campos aprobados.');
  const names = entries.map(([, field]) => field.name);
  if (new Set(names).size !== names.length) throw new Error('Hay campos de plantilla repetidos.');
  const missing = entries.filter(([key, field]) => field.required && !values[key]?.trim()).map(([key]) => key);
  if (missing.length) throw new MissingPresentationFields(missing);

  const document = await PDFDocument.load(template.pdf);
  const form = document.getForm();
  for (const [key, field] of entries) form.getTextField(field.name).setText(values[key]?.trim() || undefined);
  form.flatten();
  return document.save();
}

export function cashTotalInCents(paymentRows: readonly (number | null)[]) {
  if (paymentRows.length !== 5 || paymentRows.some(value => value !== null && !Number.isSafeInteger(value))) {
    throw new Error('Caja requiere los cinco importes o celdas vacías de C14:C18, en centavos.');
  }
  const cents = paymentRows.reduce<number>((total, amount) => total + (amount ?? 0), 0);
  if (!Number.isSafeInteger(cents)) throw new Error('Total de Caja fuera de rango.');
  return cents;
}

export async function renderPresentationDossiers(input: {
  salesMinute: PresentationTemplate;
  cashSheet: PresentationTemplate;
  salesFields: FieldValues;
  cashFields: FieldValues;
  paymentRows: readonly (number | null)[];
  contractFront: Uint8Array;
  administrativeAttachments: readonly RenderedAttachment[];
  cashAttachments: readonly RenderedAttachment[];
}) {
  const cashFields = { ...input.cashFields,
    cashTotal: new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' })
      .format(cashTotalInCents(input.paymentRows) / 100),
  };
  const [salesMinute, cashSheet] = await Promise.all([
    fillTemplate(input.salesMinute, input.salesFields),
    fillTemplate(input.cashSheet, cashFields),
  ]);
  return composePresentationDossiers({
    salesMinute,
    cashSheet,
    contractFront: input.contractFront,
    administrativeAttachments: input.administrativeAttachments,
    cashAttachments: input.cashAttachments,
  });
}
