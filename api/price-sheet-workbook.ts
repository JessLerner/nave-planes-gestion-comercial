import {createHash} from 'node:crypto';
import * as XLSX from 'xlsx';
import type {parsePriceSheet} from '../src/services/prices/monthlyPriceSheet';

type Source = ReturnType<typeof parsePriceSheet>;
export type PriceWorkbookSnapshot = {source:Source;sheetTitle:string;tabTitle:string};

const sheets = ['Metadatos','Planes','Tramos'];
const itemColumns = [
  'sourceKey','sourceCode','sourcePlanName','model','planType','totalInstallments','basicValue',
  'pureInstallment','cuota1Value','normal1','normal3','ultra','deliveryTerms',
] as const;
const segmentColumns = ['sourceKey','from','to','quotaValue','sourceLabel'] as const;
const metadataColumns = ['schema','versionId','period','sheetTitle','tabTitle','effectiveDate','firstHeader'];
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

export function encodePriceWorkbook(versionId:string,period:string,snapshot:PriceWorkbookSnapshot) {
  const {source,sheetTitle,tabTitle} = snapshot;
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
    metadataColumns,[1,versionId,period,sheetTitle,tabTitle,source.effectiveDate,source.firstHeader ?? null],
  ]),sheets[0]);
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
    [...itemColumns],...source.items.map(item=>itemColumns.map(key=>item[key])),
  ]),sheets[1]);
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
    [...segmentColumns],...source.items.flatMap(item=>item.segments.map(segment=>[
      item.sourceKey,segment.from,segment.to,segment.quotaValue,segment.sourceLabel,
    ])),
  ]),sheets[2]);
  return Uint8Array.from(XLSX.write(book,{type:'buffer',bookType:'xlsx',compression:true}));
}

function sheetRows(sheet:XLSX.WorkSheet, columns:readonly string[], maxRows:number): unknown[][] {
  if (!sheet?.['!ref']) throw new Error('Falta una pestaña del respaldo.');
  const range = XLSX.utils.decode_range(sheet['!ref']);
  if (range.s.r !== 0 || range.s.c !== 0 || range.e.c !== columns.length-1 ||
      range.e.r < 1 || range.e.r >= maxRows ||
      Object.values(sheet).some(cell=>cell && typeof cell==='object' && ('f' in cell || 'F' in cell))) {
    throw new Error('Estructura o fórmulas inesperadas en el respaldo.');
  }
  const [head,...rows] = XLSX.utils.sheet_to_json<unknown[]>(sheet,{header:1,raw:true,defval:null});
  if (JSON.stringify(head) !== JSON.stringify(columns)) throw new Error('Encabezados de respaldo inválidos.');
  return rows;
}

export function readVerifiedPriceWorkbook(
  bytes:Uint8Array, expected:{versionId:string;period:string;snapshotHash:string},
): PriceWorkbookSnapshot {
  if (bytes.byteLength > 1_050_000) throw new Error('El XLSX supera el límite del respaldo.');
  const book = XLSX.read(Uint8Array.from(bytes),{type:'array',cellFormula:true});
  if (JSON.stringify(book.SheetNames) !== JSON.stringify(sheets)) throw new Error('Pestañas de respaldo inválidas.');
  const [[schema,versionId,period,sheetTitle,tabTitle,effectiveDate,firstHeader]] =
    sheetRows(book.Sheets.Metadatos,metadataColumns,2);
  if (schema!==1 || versionId!==expected.versionId || period!==expected.period ||
      typeof sheetTitle!=='string' || typeof tabTitle!=='string' || typeof effectiveDate!=='string' ||
      effectiveDate.slice(0,7)!==period || !(firstHeader===null || typeof firstHeader==='string')) {
    throw new Error('La identidad o el período del respaldo no coincide.');
  }
  const byKey = new Map<unknown,unknown[][]>();
  for (const [sourceKey,...segment] of sheetRows(book.Sheets.Tramos,segmentColumns,2500)) {
    const rows = byKey.get(sourceKey) ?? [];
    rows.push(segment);
    byKey.set(sourceKey,rows);
  }
  const items = sheetRows(book.Sheets.Planes,itemColumns,251).map(row=>{
    const sourceKey = row[0];
    const segments = byKey.get(sourceKey);
    if (!segments?.length) throw new Error('Faltan tramos de un plan.');
    byKey.delete(sourceKey);
    return {
      ...Object.fromEntries(itemColumns.map((key,index)=>[key,row[index]])),
      segments:segments.map(([from,to,quotaValue,sourceLabel])=>({from,to,quotaValue,sourceLabel})),
    } as Source['items'][number];
  });
  if (byKey.size) throw new Error('Existen tramos sin plan.');
  const source = {firstHeader:firstHeader ?? undefined,effectiveDate,items} as Source;
  const snapshot = {source,sheetTitle,tabTitle};
  if (digest(JSON.stringify(snapshot)) !== expected.snapshotHash) throw new Error('La huella comercial del XLSX no coincide.');
  return snapshot;
}
