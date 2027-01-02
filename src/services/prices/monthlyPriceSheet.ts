function parseArgentineAmount(value: string): number | null {
  const amount = value.trim().replace(/^\$\s*/, '');
  if (!/^(?:\d+|\d{1,3}(?:[.\s]\d{3})+)(?:,\d{1,2})?$/.test(amount)) return null;
  const parsed = Number(amount.replace(/[.\s]/g, '').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

export const sheetBrands: Record<string, string> = {
  RENAULT: 'Renault', JEEP: 'Jeep/RAM', PEUGEOT: 'Peugeot', CITROEN: 'Citroën',
  FIAT: 'Fiat', LEAPMOTOR: 'Leapmotor',
};

type Cell = string | number | boolean | null;
const norm = (value: unknown) => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g,' ').toUpperCase();

export function parsePriceSheet(rows: Cell[][]) {
  const index = rows.findIndex(row => row.some(value => norm(value) === 'MODELO') && row.some(value => norm(value) === 'VALOR BASICO'));
  const header = rows[index]?.map(norm);
  const ranges = rows[index + 1] || [];
  const month = rows.slice(0, index).flat().map(norm).find(value => /^[A-Z]+ 20\d{2}$/.test(value));
  const months = 'ENERO FEBRERO MARZO ABRIL MAYO JUNIO JULIO AGOSTO SEPTIEMBRE OCTUBRE NOVIEMBRE DICIEMBRE'.split(' ');
  const monthIndex = months.indexOf(month?.split(' ')[0] || '') + 1;
  if (!header || !month || !monthIndex) throw new Error('Faltan encabezados o período.');
  const col = (pattern: RegExp) => {
    const matches = header.flatMap((value, i) => pattern.test(value) ? [i] : []);
    if (matches.length !== 1) throw new Error('Falta o se repite la columna ' + pattern.source + '.');
    return matches[0];
  };
  const model = col(/^MODELO$/), code = col(/^CODIGO(?: MODELO)?$/), type = col(/^TIPO$/);
  const term = header.findIndex((value, i) => value === 'CUOTAS' && i > type && i < col(/^VALOR BASICO$/));
  const basic = col(/^VALOR BASICO$/), pure = col(/^(CUOTA|CTA) PURA$/), first = col(/^CUOTA 1$/);
  const normal1 = col(/^NORMAL 1\b/), normal3 = col(/^NORMAL 3\b/), ultra = col(/^ULTRA$/);
  const delivery = header.findIndex(value => /^ENTREGA/.test(value));
  if (term < 0) throw new Error('No se encontró cantidad de cuotas.');
  const columns = ranges.flatMap((value, i) => {
    const match = norm(value).match(/^(?:CTA\s+)?(\d+)\s*(?:A|-)\s*(\d+)$/);
    return match ? [{ column:i, from:Number(match[1]), to:Number(match[2]) }] : [];
  });
  if (!columns.length || columns.some(({from,to},i) => from !== (i ? columns[i-1].to+1 : 2) || to < from)) {
    throw new Error('Los tramos tienen huecos o solapamientos.');
  }
  const identities = new Set<string>();
  const items = rows.slice(index + 2).flatMap((row, offset) => {
    if (!norm(row[model]) && !norm(row[code])) return [];
    const fail = (field: string): never => { throw new Error('Fila ' + (index + offset + 3) + ': revisar ' + field + '.'); };
    const amount = (position: number, zero = false) => {
      const raw = row[position];
      const value = typeof raw === 'number' ? raw : parseArgentineAmount(String(raw ?? ''));
      if (value === null || !Number.isFinite(value) || value < 0 || (!zero && value === 0) || value >= 1e12) return fail(header[position] || 'importe de tramo');
      return Math.round(value * 100) / 100;
    };
    const modelName = String(row[model] ?? '');
    const planType = row[type] === 1 || row[type] === 100 ? '100%' : String(row[type] ?? '').trim();
    const totalInstallments = Number(row[term]);
    const sourceKey = norm(row[code]) && [norm(row[code]),norm(planType),totalInstallments].join(':');
    if (!modelName.trim() || !planType || !sourceKey || identities.has(sourceKey) || !Number.isInteger(totalInstallments) || totalInstallments < 2 || totalInstallments > columns.at(-1)!.to) return fail('código, modelo, tipo o cantidad de cuotas');
    identities.add(sourceKey);
    const segments = columns.filter(({from}) => from <= totalInstallments).map(({column,from,to}) => ({from,to:Math.min(to,totalInstallments),quotaValue:amount(column),sourceLabel:from + "-" + to}));
    const factoryAmount = amount(first);
    return [{sourceKey,sourceCode:String(row[code] ?? ''),sourcePlanName:String(row[type] ?? ''),model:modelName,planType,totalInstallments,basicValue:amount(basic),pureInstallment:amount(pure),
      cuota1Value:factoryAmount,normal1:amount(normal1,true),normal3:amount(normal3,true),
      ultra:amount(ultra,true),deliveryTerms:String(row[delivery] ?? '').trim() || null,segments}];
  });
  if (!items.length) throw new Error('La pestaña no contiene planes.');
  const firstHeader = norm(ranges[first]) === 'SELLADO' ? 'Cuota 1 / Sellado' : undefined;
  return {firstHeader,effectiveDate: month.split(' ')[1] + '-' + String(monthIndex).padStart(2,'0') + '-01',items};
}
