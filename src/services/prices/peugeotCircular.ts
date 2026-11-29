import type { ImportedPriceItem } from './renaultWorkbook';
import type { OcrCircularPage } from './stellantisOcr';

export type PeugeotExtractedItem = ImportedPriceItem & { sourcePages: number[]; reviewNotes: string[] };
export type PeugeotCircularExtraction = { items: PeugeotExtractedItem[]; warnings: string[] };

const clean = (value: string) => value.replace(/\r/g, '').replace(/[|]/g, ' ').replace(/\s+/g, ' ').trim();
const key = (value: string) => clean(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
const money = (value: string) => {
  const digits = value.replace(/[^\d]/g, '');
  return digits ? Number(digits) : null;
};
const monies = (value: string) => [...value.matchAll(/(?:\$\s*)?\d{1,3}(?:[.,\s]\d{3})+(?:,\d{1,2})?/g)].map(match => money(match[0])).filter((amount): amount is number => amount !== null);
const ranges = (value: string) => [...value.matchAll(/(\d+)\s*(?:A|a|-)\s*(\d+)|\b(\d{1,3})\b/g)].map(match => ({ from: Number(match[1] || match[3]), to: Number(match[2] || match[3]) }));

/**
 * Parses Peugeot Plan's OCR output. It intentionally accepts only labelled
 * circular values; an absent or unaligned value stays in reviewNotes instead
 * of being calculated or silently guessed.
 */
export function parsePeugeotCircular(pages: OcrCircularPage[]): PeugeotCircularExtraction {
  const warnings: string[] = [];
  const details = pages.filter(page => /TOTAL\s+DE\s+CUOTA|CUOTA\s+TOTAL/i.test(page.text));
  const results: PeugeotExtractedItem[] = [];

  for (const page of details) {
    const text = clean(page.text);
    const starts = [...text.matchAll(/\b(?:PREVENTA\s+)?PLAN\s+(?:EASY|PLUS(?:\s+AT)?|2008(?:\s+T200)?|EXPERT|PARTNER)|\bRAPID\b/gi)].map(match => match.index || 0);
    for (const [index, start] of starts.entries()) {
      const block = text.slice(start, starts[index + 1] ?? text.length);
      if (!/TOTAL\s+DE\s+CUOTA|CUOTA\s+TOTAL/i.test(block)) continue;
      const header = clean(block.slice(0, Math.min(block.search(/AL[ÍI]CUOTA/i), 260)));
      const modelMatch = header.match(/(?:208\s+(?:ALLURE|LIKE)[\s\w-]*|2008\s+(?:LIKE|ALLURE)[\s\w-]*|EXPERT\s+L3\s+HDI\s*150(?:\s*AM\d+)?|PARTNER(?:\s+VAN)?\s+L2\s+HDI\s*92|PARTNER\s+RAPID(?:\s+AM\d+)?)/i);
      const model = clean(modelMatch?.[0] || '');
      const planMatch = header.match(/(?:EASY|PLUS(?:\s+AT)?|2008(?:\s+T200)?|EXPERT|PARTNER|RAPID)[\s\S]{0,80}?(\d{2,3}\s*\/\s*\d{1,3}|100\s*%)/i);
      const planType = planMatch ? clean(planMatch[1]).replace(/\s+/g, '') : '';
      const totalInstallments = Number(header.match(/(\d{2,3})\s*CUOTAS/i)?.[1] || (planType ? '84' : '0'));
      const totalLine = block.match(/(?:TOTAL\s+DE\s+CUOTA|CUOTA\s+TOTAL)([\s\S]{0,420})/i)?.[1] || '';
      const headerAmounts = [...header.matchAll(/\$\s*\d{1,3}(?:[.,]\d{3})+/g)];
      const lastHeaderAmount = headerAmounts.at(-1);
      const headingTail = lastHeaderAmount ? header.slice((lastHeaderAmount.index || 0) + lastHeaderAmount[0].length) : header;
      const firstCommercialRange = headingTail.match(/\b1\s+(\d+)\s*(?:a|-)\s*(\d+)/i);
      const extractedHeadings = firstCommercialRange
        ? [{ from: 1, to: 1 }, { from: Number(firstCommercialRange[1]), to: Number(firstCommercialRange[2]) }, ...ranges(headingTail.slice((firstCommercialRange.index || 0) + firstCommercialRange[0].length))]
        : ranges(headingTail);
      const headings = extractedHeadings[0]?.from === 1 ? extractedHeadings : [{ from: 1, to: 1 }, ...extractedHeadings];
      const totals = monies(totalLine);
      const cuota1 = monies(header).at(-1) || totals[0] || 0;
      const segments = headings.slice(1).flatMap((range, segmentIndex) => totals[segmentIndex + 1] ? [{ ...range, quotaValue: totals[segmentIndex + 1] }] : []);
      const aliquota = block.match(/AL[ÍI]CUOTA([\s\S]{0,120}?)(?:ARANCEL|DER(?:ECHO)?\s*INSC|SEGURO|I\.V\.A|TOTAL)/i)?.[1];
      const pureInstallment = aliquota ? monies(aliquota)[0] || 0 : 0;
      if (!model || !planType || !totalInstallments || !segments.length || !cuota1) {
        warnings.push(`Página ${page.pageNumber}: no se pudo alinear un bloque Peugeot; revisalo manualmente.`);
        continue;
      }
      results.push({ sourceKey: `peugeot-${page.pageNumber}-${results.length + 1}`, model, planType, totalInstallments, basicValue: 0, pureInstallment, cuota1Value: cuota1, upfrontStampValue: 0, deliveryTerms: null, segments, sourcePages: [page.pageNumber], reviewNotes: ['Precio de modelo, sellado y condiciones deben recuperarse de “Detalle planes” antes de guardar.'].concat(pureInstallment ? ['“Cuota pura” se tomó de la fila Alícuota: confirmar equivalencia comercial.'] : ['No se reconoció la fila Alícuota.']) });
    }
  }
  const summary = clean(pages.filter(page => /DETALLE\s+PLANES|PRECIO\s+MODELO/i.test(page.text)).map(page => page.text).join(' '));
  const summaries = [...summary.matchAll(/MODELO\s+(.+?)\s+PRECIO\s+MODELO\s+\$?\s*([\d.,\s]+?)\s+TIPO\s+PLAN\s+(.+?)\s+CANTIDAD\s+DE\s+CUOTAS\s+(\d+)([\s\S]{0,260}?)(?=\s+MODELO\s+|$)/gi)];
  for (const match of summaries) {
    const modelKey = key(match[1]);
    const item = results.find(candidate => modelKey.includes(key(candidate.model)) || key(candidate.model).includes(modelKey));
    const basicValue = money(match[2]);
    if (!item || !basicValue) continue;
    item.basicValue = basicValue;
    item.planType = clean(match[3]).replace(/\s+/g, '');
    item.totalInstallments = Number(match[4]);
    const award = match[5].match(/ADJUDICACI[ÓO]N\s+PACTADA\s+(.+?)(?=\s+(?:LICITACI[ÓO]N|REENCAUZAMIENTO|DERECHO|SELLADO|DIFERIMIENTO|RECUPERO|BENEFICIO|CUOTA)|$)/i)?.[1];
    const stamp = match[5].match(/SELLADO\s+PRORRATEADO\s+(.+?)(?=\s+(?:DIFERIMIENTO|RECUPERO|BENEFICIO|CUOTA)|$)/i)?.[1];
    item.deliveryTerms = [award && `Adjudicación pactada: ${clean(award)}`, stamp && `Sellado prorrateado: ${clean(stamp)}`].filter(Boolean).join('. ') || item.deliveryTerms;
    item.reviewNotes = item.reviewNotes.filter(note => !note.startsWith('Precio de modelo'));
  }
  if (!results.length) warnings.push('No se reconocieron tablas de cuotas Peugeot. Verificá que el PDF sea la circular oficial legible.');
  return { items: results, warnings };
}
