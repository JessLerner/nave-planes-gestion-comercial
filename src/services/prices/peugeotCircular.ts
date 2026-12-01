import type { ImportedPriceItem } from './renaultWorkbook';
import type { OcrCircularPage } from './stellantisOcr';

import { extractCircularDate, normalizePlanIdentity, parseArgentineAmount, splitOfficialInstallment } from './priceCircular';

export type PeugeotExtractedItem = ImportedPriceItem & { planIdentity: string; sourcePages: number[]; reviewNotes: string[] };
export type PeugeotCircularExtraction = { items: PeugeotExtractedItem[]; warnings: string[]; issuedOn: string | null };

const clean = (value: string) => value.replace(/\r/g, '').replace(/[|]/g, ' ').replace(/\s+/g, ' ').trim();
const key = (value: string) => clean(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
const totalLabel = /\b(?:TOTAL\s*DE\s*CUOTA|CUOTA\s*TOTAL)\b/i;
const aliquotaLabel = /\bAL[ÍI]\s*CUOTA\b/i;
const stampLabel = /\bSELLADO(?:\s*PRORRATEADO)?\b/i;
const summaryLabels = /\b(?:DETALLE\s*PLANES|PRECIO\s*MODELO)\b/i;
const monies = (value: string) => [...value.matchAll(/(?:\$\s*)?\d[\d.,]*/g)].map(match => parseArgentineAmount(match[0]));
const ranges = (value: string) => [...value.matchAll(/(\d+)\s*(?:A|a|-)\s*(\d+)|\b(\d{1,3})\b/g)].map(match => ({ from: Number(match[1] || match[3]), to: Number(match[2] || match[3]) }));

/**
 * Parses Peugeot Plan's OCR output. It intentionally accepts only labelled
 * circular values; an absent or unaligned value stays in reviewNotes instead
 * of being calculated or silently guessed.
 */
export function parsePeugeotCircular(pages: OcrCircularPage[]): PeugeotCircularExtraction {
  const warnings: string[] = [];
  const issuedOn = extractCircularDate(pages.map(page => page.text).join('\n'));
  if (!issuedOn) warnings.push('Fecha de emisión ilegible o ambigua. Verificala en el PDF.');
  const details = pages.filter(page => totalLabel.test(page.text));
  const results: PeugeotExtractedItem[] = [];

  for (const page of details) {
    const text = clean(page.text);
    const starts = [...text.matchAll(/\b(?:PREVENTA\s+)?PLAN\s+(?:EASY|PLUS(?:\s+AT)?|2008(?:\s+T200)?|EXPERT|PARTNER)|\bRAPID\b/gi)].map(match => match.index || 0);
    for (const [index, start] of starts.entries()) {
      const block = text.slice(start, starts[index + 1] ?? text.length);
      const totalRow = totalLabel.exec(block);
      if (!totalRow) continue;
      const aliquotaStart = block.search(aliquotaLabel);
      const header = clean(block.slice(0, Math.min(aliquotaStart < 0 ? totalRow.index : aliquotaStart, 260)));
      const planIdentity = normalizePlanIdentity(block.match(/^(?:PREVENTA\s+)?PLAN\s+(EASY|PLUS(?:\s+AT)?|2008(?:\s+T200)?|EXPERT|PARTNER)|^(RAPID)\b/i)?.slice(1).find(Boolean) || '');
      const modelMatch = header.match(/(?:208\s+(?:ALLURE|LIKE)[\s\w-]*|2008\s+(?:LIKE|ALLURE)[\s\w-]*|EXPERT\s+L3\s+HDI\s*150(?:\s*AM\d+)?|PARTNER(?:\s+VAN)?\s+L2\s+HDI\s*92|PARTNER\s+RAPID(?:\s+AM\d+)?)/i);
      const model = clean(modelMatch?.[0] || '');
      const planMatch = header.match(/(?:EASY|PLUS(?:\s+AT)?|2008(?:\s+T200)?|EXPERT|PARTNER|RAPID)[\s\S]{0,80}?(\d{2,3}\s*\/\s*\d{1,3}|100\s*%)/i);
      const planType = planMatch ? clean(planMatch[1]).replace(/\s+/g, '') : '';
      const totalInstallments = Number(header.match(/(\d{2,3})\s*CUOTAS/i)?.[1] || '0');
      const totalStart = totalRow.index + totalRow[0].length;
      const totalLine = block.slice(totalStart, totalStart + 420);
      const headerAmounts = [...header.matchAll(/\$\s*\d[\d.,]*/g)];
      const lastHeaderAmount = headerAmounts.at(-1);
      const headingTail = lastHeaderAmount ? header.slice((lastHeaderAmount.index || 0) + lastHeaderAmount[0].length) : header;
      const firstCommercialRange = headingTail.match(/\b1\s+(\d+)\s*(?:a|-)\s*(\d+)/i);
      const extractedHeadings = firstCommercialRange
        ? [{ from: 1, to: 1 }, { from: Number(firstCommercialRange[1]), to: Number(firstCommercialRange[2]) }, ...ranges(headingTail.slice((firstCommercialRange.index || 0) + firstCommercialRange[0].length))]
        : ranges(headingTail);
      const headings = extractedHeadings[0]?.from === 1 ? extractedHeadings : [{ from: 1, to: 1 }, ...extractedHeadings];
      const totals = monies(totalLine);
      const cuota1 = (lastHeaderAmount ? parseArgentineAmount(lastHeaderAmount[0]) : null) ?? totals[0] ?? 0;
      const beforeTotal = block.slice(0, totalRow.index);
      const stampStart = stampLabel.exec(beforeTotal);
      const stampLine = stampStart ? beforeTotal.slice(stampStart.index + stampStart[0].length) : '';
      const stampCells = stampLine.match(/^\s*((?:(?:(?:\$\s*)?[\d.,]+|[-–])(?:\s+|$))+)/)?.[1].match(/(?:\$\s*)?[\d.,]+|[-–]/g);
      const stampValues = stampCells?.map(cell => /^[-–]$/.test(cell) ? 0 : parseArgentineAmount(cell));
      const alignedStamp = stampValues?.length === headings.length && stampValues.every((value, index) => value !== null && totals[index] != null && value <= totals[index]);
      const segments = headings.slice(1).flatMap((range, segmentIndex) => {
        const total = totals[segmentIndex + 1];
        if (!total) return [];
        const stamp = alignedStamp ? stampValues[segmentIndex + 1] : null;
        return [{ ...range, ...(stamp === null ? { quotaValue: total } : splitOfficialInstallment(total, stamp, true)) }];
      });
      const aliquota = block.match(/\bAL[ÍI]\s*CUOTA\b([\s\S]{0,120}?)(?:ARANCEL|DER(?:ECHO)?\s*INSC|SEGURO|I\.V\.A|TOTAL)/i)?.[1];
      const pureInstallment = aliquota ? monies(aliquota)[0] || 0 : 0;
      if (!planIdentity || !model || !planType || !totalInstallments || !segments.length || !cuota1) {
        warnings.push(`Página ${page.pageNumber}: no se pudo alinear un bloque Peugeot; revisalo manualmente.`);
        continue;
      }
      results.push({ sourceKey: `peugeot-${page.pageNumber}-${results.length + 1}`, planIdentity, model, planType, totalInstallments, basicValue: 0, pureInstallment, cuota1Value: cuota1, upfrontStampValue: 0, deliveryTerms: null, segments, sourcePages: [page.pageNumber], reviewNotes: ['Precio de modelo y condiciones deben recuperarse de “Detalle planes” antes de guardar.', ...(!alignedStamp ? ['Sellado por tramo sin desglose confirmado. Revisá la tabla oficial.'] : []), ...(segments.length !== headings.length - 1 ? ['Hay totales de tramo ilegibles o incompletos. Revisá los tramos contra el PDF.'] : [])].concat(pureInstallment ? ['“Cuota pura” se tomó de la fila Alícuota: confirmar equivalencia comercial.'] : ['No se reconoció la fila Alícuota.']) });
    }
  }
  const summary = clean(pages.filter(page => summaryLabels.test(page.text)).map(page => page.text).join(' '));
  const summaries = [...summary.matchAll(/MODELO\s+(.+?)\s+PRECIO\s*MODELO\s+\$?\s*([\d.,\s]+?)\s+TIPO\s*PLAN\s+(.+?)\s+CANTIDAD\s*DE\s*CUOTAS\s+(\d+)([\s\S]{0,260}?)(?=\s+MODELO\s+|$)/gi)];
  const usedSummaries = new Set<string>();
  for (const match of summaries) {
    const modelKey = key(match[1]);
    const candidates = results.filter(candidate => (' ' + modelKey + ' ').includes(' ' + key(candidate.model) + ' '));
    const labelled = candidates.filter(candidate => modelKey.startsWith(candidate.planIdentity + ' ') || modelKey.startsWith('PLAN ' + candidate.planIdentity + ' '));
    const summaryType = clean(match[3]).replace(/\s+/g, '');
    const matches = labelled.length ? labelled : candidates.filter(candidate => candidate.planType === summaryType && candidate.totalInstallments === Number(match[4]));
    const item = matches.length === 1 ? matches[0] : null;
    const basicValue = parseArgentineAmount(match[2]);
    if (!item || !basicValue || usedSummaries.has(item.sourceKey)) {
      warnings.push('Detalle de plan ambiguo o duplicado: ' + clean(match[1]) + '. Verificá los importes.');
      if (item) item.basicValue = 0;
      continue;
    }
    usedSummaries.add(item.sourceKey);
    item.basicValue = basicValue;
    item.planType = clean(match[3]).replace(/\s+/g, '');
    item.totalInstallments = Number(match[4]);
    const award = match[5].match(/ADJUDICACI[ÓO]N\s+PACTADA\s+(.+?)(?=\s+(?:LICITACI[ÓO]N|REENCAUZAMIENTO|DERECHO|SELLADO|DIFERIMIENTO|RECUPERO|BENEFICIO|CUOTA)|$)/i)?.[1];
    const stamp = match[5].match(/SELLADO\s+PRORRATEADO\s+(.+?)(?=\s+(?:DIFERIMIENTO|RECUPERO|BENEFICIO|CUOTA)|$)/i)?.[1];
    item.deliveryTerms = [award && `Adjudicación pactada: ${clean(award)}`, stamp && `Sellado prorrateado: ${clean(stamp)}`].filter(Boolean).join('. ') || item.deliveryTerms;
    item.reviewNotes = item.reviewNotes.filter(note => !note.startsWith('Precio de modelo'));
  }
  if (!results.length) warnings.push('No se reconocieron tablas de cuotas Peugeot. Verificá el PDF o cargá los planes manualmente.');
  if (new Set(results.map(item => item.planIdentity)).size !== results.length) warnings.push('Hay identidades de plan repetidas. Corregilas antes de guardar.');
  return { items: results, warnings, issuedOn };
}
