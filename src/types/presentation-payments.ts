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
