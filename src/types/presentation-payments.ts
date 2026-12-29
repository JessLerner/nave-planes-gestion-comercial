export const presentationPaymentMethods = ['lapos', 'efectivo', 'transferencia', 'mercado_pago'] as const;
export const presentationPaymentLabels = ['LAPOS presencial', 'Efectivo', 'Transferencia', 'Mercado Pago'] as const;
export const presentationPaymentCompanyFields = ['laposCompany', 'cashCompany', 'transferCompany', 'mercadoPagoCompany'] as const;

export function presentationPaymentCompany(brand: string, method: string) {
  if (method === 'efectivo') return 'NAVE.PLAN';
  const normalized = brand.normalize('NFD').replace(/\p{Mark}/gu, '').trim().toUpperCase();
  if (normalized === 'FIAT') return 'VERONA';
  if (['CITROEN', 'PEUGEOT', 'LEAPMOTOR', 'LEAPMOTORS', 'MG'].includes(normalized)) return 'LEMANS';
  if (normalized === 'JEEP') return 'MOENA';
  if (normalized === 'RENAULT') return 'LUMIERE';
  return null;
}

export const maxPresentationPayments = 10;
export type PresentationPaymentLine = { method: typeof presentationPaymentMethods[number]; amount: number };
export type PresentationCashPayments = {
  amounts: (number | null)[];
  reviewedTotal: number;
  lines?: PresentationPaymentLine[];
  mercadoPagoFunding?: 'card' | 'without_card';
};
export const presentationReceiptKinds = Array.from({ length: maxPresentationPayments }, (_, index) =>
  index === 0 ? 'payment_receipt' : 'payment_receipt_' + (index + 1));

export function aggregatePresentationPayments(lines: readonly PresentationPaymentLine[]) {
  return presentationPaymentMethods.map(method => lines.reduce((sum, line) => sum + (line.method === method ? line.amount : 0), 0) || null);
}
