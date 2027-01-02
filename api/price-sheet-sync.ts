import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { parsePriceSheet, sheetBrands } from '../src/services/prices/monthlyPriceSheet.ts';

export type SheetTab = {title:string; hidden?:boolean; brandKey?:string};

export async function stagePriceSheet(db: PoolClient, userId: string, sourceId: string,
  sourceTabs: SheetTab[], readValues: (tab: SheetTab) => Promise<Parameters<typeof parsePriceSheet>[0] | undefined>, sheetTitle = '', requiresBackup = false) {
  const brandKey = (tab: SheetTab) => tab.brandKey ?? tab.title;
  const tabs = sourceTabs.filter(tab=>Object.hasOwn(sheetBrands,brandKey(tab)));
  if (new Set(tabs.map(brandKey)).size !== tabs.length) throw new Error('La identidad de marca está repetida.');
  const visible = tabs.filter(tab=>!tab.hidden);
  if (!visible.length) throw new Error('La hoja no tiene listas de marcas visibles.');
  const expected = Object.keys(sheetBrands);
  if (expected.some(name=>!tabs.some(tab=>brandKey(tab)===name))) throw new Error('La fuente no contiene todas las pestañas comerciales esperadas.');
  const results: Array<{brand:string;status:'pending_review'|'unchanged'|'error'|'indeterminate';message?:string; prepared?: {brand:string;versionId:string;versionNumber:number;baseId:string|null;period:string;snapshotHash:string;digest:string;contentBase64:string}}> = [];
  for (const tab of visible) {
    const brand = sheetBrands[brandKey(tab)];
    await db.query('savepoint sheet_brand');
    try {
      const values = await readValues(tab);
      if (!values || values.length >= 250) throw new Error('La pestaña está vacía o supera el rango de importación.');
      const source = parsePriceSheet(values);
      const hash = priceSheetFingerprint(source,sheetTitle,tab.title);
      const current = (await db.query<{ id:string; hash:string|null; date:string; source_id:string|null }>(
        "select id,sheet_snapshot_hash as hash,effective_date::text as date,sheet_source_id as source_id from public.price_list_versions where brand=$1 and ($2::boolean or sheet_snapshot_hash is not null) and status='published_to_managers' order by effective_date desc,version_number desc limit 1 for update",
        [brand,requiresBackup])).rows[0];
      if (current?.date > source.effectiveDate) throw new Error('La pestaña corresponde a un período anterior al publicado.');
      let unchanged = current?.hash === hash;
      if (requiresBackup && current?.date === source.effectiveDate) {
        const known = (await db.query("select 1 from public.price_sheet_jobs j where j.backup_receipts @> jsonb_build_array(jsonb_build_object('versionId', $1::text)) limit 1",[current.id])).rowCount;
        if (!known || current.source_id !== sourceId) {
          const plans = Object.fromEntries(source.items.map(item=>[item.sourceKey,{
            model:item.model.trim(),planType:item.planType.trim(),totalInstallments:item.totalInstallments,
            basicValue:item.basicValue,pureInstallment:item.pureInstallment,cuota1Value:item.cuota1Value,
            normal1:item.normal1,normal3:item.normal3,ultra:item.ultra,deliveryTerms:item.deliveryTerms,
            segments:item.segments.map(segment=>[segment.from,segment.to,segment.quotaValue]),
          }]));
          const verdict = current.source_id === sourceId ? (await db.query<{verdict:string}>(
            'select public.compare_legacy_price_sheet($1,$2,$3,$4,$5::jsonb) as verdict',
            [current.id,sourceId,tab.title,source.effectiveDate,JSON.stringify(plans)],
          )).rows[0]?.verdict : 'identity';
          if (verdict !== 'changed' && verdict !== 'unchanged') {
            const message = verdict === 'identity' ? 'No se pudo acreditar la identidad de la fuente o la pestaña vigente.'
              : 'Faltan datos comerciales de la lista vigente para comprobar el cambio.';
            results.push({brand,status:'indeterminate',message});
            await db.query('release savepoint sheet_brand');
            continue;
          }
          unchanged = verdict === 'unchanged';
        }
      }
      const prepare = (versionId:string,versionNumber:number) => {
        const content = Buffer.from(JSON.stringify({source,sheetTitle,tabTitle:tab.title}));
        return {brand,versionId,versionNumber,baseId:current?.id ?? null,period:source.effectiveDate.slice(0,7),
          snapshotHash:hash,digest:createHash('sha256').update(content).digest('hex'),contentBase64:content.toString('base64')};
      };
      const pending = (await db.query(
        "select id,version_number from public.price_list_versions where brand=$1 and status='draft' and sheet_snapshot_hash=$2 and based_on_version_id is not distinct from $3::uuid limit 1",
        [brand,hash,current?.id ?? null])).rows[0];
      if (unchanged || pending) {
        await db.query(`insert into public.price_list_import_audit(actor_id,source_id,source_tab,brand,effective_date,previous_version_id,previous_snapshot_hash,new_snapshot_hash,outcome,changed_summary) values($1,$2,$3,$4,$5,$6,$7,$8,'unchanged',$9::jsonb)`,[userId,sourceId,tab.title,brand,source.effectiveDate,current?.id ?? null,current?.hash ?? null,hash,JSON.stringify({reason:'snapshot_identical'})]);
        results.push(unchanged ? {brand,status:'unchanged'} :
          {brand,status:'pending_review',prepared:requiresBackup ? prepare(pending.id,pending.version_number) : undefined});
      } else {
        const version = (await db.query<{id:string;version_number:number}>(
          "insert into public.price_list_versions(brand,name,effective_date,version_number,status,created_by,sheet_snapshot_hash,based_on_version_id,sheet_source_id,sheet_source_tab) select $1,$2,$3,coalesce(max(version_number),0)+1,'draft',$4,$5,$6,$7,$8 from public.price_list_versions where brand=$1 and effective_date=$3 returning id,version_number",
          [brand,'Lista '+brand+' '+source.effectiveDate,source.effectiveDate,userId,hash,current?.id ?? null,sourceId,tab.title])).rows[0];
        for (const [index,item] of source.items.entries()) {
          const saved = (await db.query<{id:string}>(
            'insert into public.price_list_items(price_list_version_id,source_key,model,plan_type,total_installments,basic_value,pure_installment,source_details,base_surcharge,delivery_terms,sort_order,subscription_normal_1,subscription_normal_3,subscription_ultra) values($1,$2,$3,$4,$5,$6,$7,$13,0,$8,$9,$10,$11,$12) returning id',
            [version.id,item.sourceKey,item.model,item.planType,item.totalInstallments,item.basicValue,item.pureInstallment,item.deliveryTerms,index,item.normal1,item.normal3,item.ultra,JSON.stringify({firstHeader:source.firstHeader,sheetTitle,tabTitle:tab.title})])).rows[0];
          await db.query('insert into public.price_list_factory_values(price_list_item_id,cuota_1_value) values($1,$2)',[saved.id,item.cuota1Value]);
          for (const [order,segment] of item.segments.entries()) {
            await db.query('insert into public.price_list_installment_segments(price_list_item_id,installment_from,installment_to,quota_value,sort_order,source_label) values($1,$2,$3,$4,$5,$6)',[saved.id,segment.from,segment.to,segment.quotaValue,order,segment.sourceLabel]);
          }
        }
        await db.query(`insert into public.price_list_import_audit(actor_id,source_id,source_tab,brand,effective_date,previous_version_id,previous_snapshot_hash,new_version_id,new_snapshot_hash,outcome,changed_summary) values($1,$2,$3,$4,$5,$6,$7,$8,$9,'drafted',$10::jsonb)`,[userId,sourceId,tab.title,brand,source.effectiveDate,current?.id ?? null,current?.hash ?? null,version.id,hash,JSON.stringify({items:source.items.length})]);
        results.push({brand,status:'pending_review',prepared:requiresBackup ? prepare(version.id,version.version_number) : undefined});
      }
      await db.query('release savepoint sheet_brand');
    } catch (error) {
      await db.query('rollback to savepoint sheet_brand');
      await db.query('release savepoint sheet_brand');
      const message = error instanceof Error && !('code' in error) ? error.message : 'No se pudo guardar la marca. Se conservó la versión anterior.';
      results.push({brand,status:'error',message});
    }
  }
  return results;
}

export function priceSheetFingerprint(source: ReturnType<typeof parsePriceSheet>, sheetTitle: string, tabTitle: string) {
  return createHash('sha256').update(JSON.stringify({source,sheetTitle,tabTitle})).digest('hex');
}
