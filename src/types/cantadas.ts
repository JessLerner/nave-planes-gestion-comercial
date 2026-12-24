export const cantadaFields = [
  ['subscription', 'N° Suscripción'], ['date', 'Fecha'], ['client', 'Cliente'],
  ['brand', 'Marca'], ['model', 'Modelo'], ['plan', 'Tipo de Plan'],
  ['modality', 'Normal/Ultra'], ['origin', 'Origen del Dato'],
  ['seller', 'Vendedor'], ['team', 'Equipo de Venta'],
  ['quota', 'Valor Cuota #1'], ['collected', 'Monto Cobrado'],
  ['remaining', 'Monto Restante seña'], ['condition', 'Seña o Completa'],
  ['approvedBy', 'Autorizó Descuento'], ['debit', 'Débito Automático'],
] as const;

export type CantadaField = typeof cantadaFields[number][0];
// Display values are the cell text from Sheets. DNI is search-only.
export type CantadaValues = Record<CantadaField, string | null>;
export const cantadaReadOnly = ['remaining'] as const;
export const isCantadaReadOnly = (key: CantadaField) =>
  (cantadaReadOnly as readonly CantadaField[]).includes(key);
export type CantadaRow = { id: string; revision: string | null; fields: CantadaValues; state: string; issue?: string };
