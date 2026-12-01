import type { PeugeotExtractedItem } from './peugeotCircular';
import { parseArgentineAmount, splitOfficialInstallment } from './priceCircular';

export const circularFields = {
  model: 'Modelo', planType: 'Tipo de plan', totalInstallments: 'Cantidad de cuotas',
  basicValue: 'Precio del modelo', pureInstallment: 'Cuota pura', cuota1Value: 'Cuota 1',
  upfrontStampValue: 'Sellado inicial', deliveryTerms: 'Condiciones', segments: 'Tramos',
} as const;
type CircularField = keyof typeof circularFields;
type CircularMoneyField = 'basicValue' | 'pureInstallment' | 'cuota1Value' | 'upfrontStampValue';
const moneyFields = ['basicValue', 'pureInstallment', 'cuota1Value', 'upfrontStampValue'] as const;
export const isCircularMoneyField = (field: CircularField): field is CircularMoneyField => moneyFields.some(value => value === field);

export type CircularReview = {
  amounts: Record<CircularMoneyField, string>;
  fields: CircularField[]; segments: string; baseKey: string; priorDate: string; priorDocumentId: string;
};
const amountForReview = (amount: number) => amount.toLocaleString('es-AR', { maximumFractionDigits: 2 });
export const allCircularFields = Object.keys(circularFields) as CircularField[];

export function readCircularSegments(text: string) {
  const lines = text.split(';').map(line => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error('Ingresá los tramos de la circular o desmarcá Aplicar tramos.');
  return lines.map(line => {
    const match = line.match(/^(\d+)\s*-\s*(\d+)\s*:\s*([^|]+?)\s*\|\s*(?:(sin sellado)|([^|]+?)\s*\|\s*(incluido|adicional))$/i);
    if (!match) throw new Error('Indicá si cada tramo tiene sellado incluido, adicional o sin sellado, según el PDF.');
    const amount = parseArgentineAmount(match[3]);
    const stamp = match[4] ? 0 : parseArgentineAmount(match[5]);
    if (amount === null || stamp === null) throw new Error('Revisá los importes de los tramos.');
    return { from: Number(match[1]), to: Number(match[2]), ...splitOfficialInstallment(amount, stamp, match[6]?.toLowerCase() === 'incluido') };
  });
}

export function startCircularReview(item: PeugeotExtractedItem): CircularReview {
  const amount = (value: number) => value.toLocaleString('es-AR', { maximumFractionDigits: 2 });
  const formatAmount = (value: number) => Number.isFinite(value) ? amount(value) : '';
  return {
    fields: allCircularFields.filter(field => {
      const value = item[field];
      return Array.isArray(value) ? value.length > 0 : typeof value === 'number' ? Number.isFinite(value) && value !== 0 : Boolean(value);
    }),
    amounts: { basicValue: formatAmount(item.basicValue), pureInstallment: formatAmount(item.pureInstallment),
      cuota1Value: formatAmount(item.cuota1Value), upfrontStampValue: formatAmount(item.upfrontStampValue) },
    segments: item.segments.map(segment => {
      const total = amount(segment.quotaValue + (segment.stampValue || 0));
      const stamp = segment.stampValue === undefined ? '' : segment.stampValue === 0 ? ' | sin sellado'
        : ' | ' + amount(segment.stampValue) + ' | incluido';
      return segment.from + '-' + segment.to + ': ' + total + stamp;
    }).join('; '),
    baseKey: '', priorDate: '', priorDocumentId: '',
  };
}

export function manualCircularPlan(sourceKey: string): PeugeotExtractedItem {
  return {
    sourceKey, planIdentity: '', model: '', planType: '', totalInstallments: NaN, basicValue: NaN,
    pureInstallment: NaN, cuota1Value: NaN, upfrontStampValue: NaN, deliveryTerms: null,
    segments: [], sourcePages: [], reviewNotes: [],
  };
}

export function reviewedCircularFields(item: PeugeotExtractedItem, review: CircularReview) {
  if (!review.fields.length) throw new Error('Marcá los campos que modifica cada plan antes de guardar.');
  return Object.fromEntries(review.fields.map(field => {
    if (field === 'segments') return [field, readCircularSegments(review.segments)];
    const value = isCircularMoneyField(field) ? parseArgentineAmount(review.amounts[field]) : item[field];
    if ((isCircularMoneyField(field) && value === null) || (typeof value === 'number' && !Number.isFinite(value)) || ((field === 'model' || field === 'planType') && !String(value).trim())) {
      throw new Error('Completá ' + circularFields[field].toLowerCase() + ' o desmarcá ese campo.');
    }
    return [field, field === 'deliveryTerms' ? value || null : value];
  }));
}
