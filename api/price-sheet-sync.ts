import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { parsePriceSheet, sheetBrands } from '../src/services/prices/monthlyPriceSheet.ts';

export type SheetTab = {title:string; hidden?:boolean};

export async function publishPriceSheet(db: PoolClient, userId: string, sourceId: string,
  sourceTabs: SheetTab[], readValues: (tab: SheetTab) => Promise<Parameters<typeof parsePriceSheet>[0] | undefined>) {
  const tabs = sourceTabs.filter(tab=>Object.hasOwn(sheetBrands,tab.title));
  const visible = tabs.filter(tab=>!tab.hidden);
  if (!visible.length) throw new Error('La hoja no tiene listas de marcas visibles.');
  const expected = Object.keys(sheetBrands);
  if (expected.some(name=>!tabs.some(tab=>tab.title===name))) throw new Error('La fuente no contiene todas las pestañas comerciales esperadas.');
  const results: Array<{brand:string;status:'published'|'unchanged'|'error';message?:string}> = [];
  for (const tab of visible) {
    const brand = sheetBrands[tab.title];
    await db.query('savepoint sheet_brand');
    try {
      const values = await readValues(tab);
      if (!values || values.length >= 250) throw new Error('La pestaña está vacía o supera el rango de importación.');
      const source = parsePriceSheet(values);
      const hash = createHash('sha256').update(JSON.stringify(source)).digest('hex');
      const current = (await db.query<{ id:string; hash:string|null; date:string }>(
        "select id,sheet_snapshot_hash as hash,effective_date::text as date from public.price_list_versions where brand=$1 and sheet_snapshot_hash is not null and status='published_to_managers' order by effective_date desc,version_number desc limit 1 for update",
        [brand])).rows[0];
      if (current?.date > source.effectiveDate) throw new Error('La pestaña corresponde a un período anterior al publicado.');
      if (current?.hash === hash) {
        await db.query(`insert into public.price_list_import_audit(actor_id,source_id,source_tab,brand,effective_date,previous_version_id,previous_snapshot_hash,new_snapshot_hash,outcome,changed_summary) values($1,$2,$3,$4,$5,$6,$7,$8,'unchanged',$9::jsonb)`,[userId,sourceId,tab.title,brand,source.effectiveDate,current?.id ?? null,current?.hash ?? null,hash,JSON.stringify({reason:'snapshot_identical'})]);
        results.push({brand,status:'unchanged'});
      } else {
        const version = (await db.query<{id:string}>(
          "insert into public.price_list_versions(brand,name,effective_date,version_number,status,published_for_managers_at,created_by,sheet_snapshot_hash,based_on_version_id,sheet_source_id,sheet_source_tab) select $1,$2,$3,coalesce(max(version_number),0)+1,'published_to_managers',now(),$4,$5,$6,$7,$8 from public.price_list_versions where brand=$1 and effective_date=$3 returning id",
          [brand,'Lista '+brand+' '+source.effectiveDate,source.effectiveDate,userId,hash,current?.id ?? null,sourceId,tab.title])).rows[0];
        for (const [index,item] of source.items.entries()) {
          const saved = (await db.query<{id:string}>(
            'insert into public.price_list_items(price_list_version_id,source_key,model,plan_type,total_installments,basic_value,pure_installment,source_details,base_surcharge,delivery_terms,sort_order,subscription_normal_1,subscription_normal_3,subscription_ultra) values($1,$2,$3,$4,$5,$6,$7,$13,0,$8,$9,$10,$11,$12) returning id',
            [version.id,item.sourceKey,item.model,item.planType,item.totalInstallments,item.basicValue,item.pureInstallment,item.deliveryTerms,index,item.normal1,item.normal3,item.ultra,JSON.stringify({firstHeader:source.firstHeader})])).rows[0];
          await db.query('insert into public.price_list_factory_values(price_list_item_id,cuota_1_value) values($1,$2)',[saved.id,item.cuota1Value]);
          for (const [order,segment] of item.segments.entries()) {
            await db.query('insert into public.price_list_installment_segments(price_list_item_id,installment_from,installment_to,quota_value,sort_order,source_label) values($1,$2,$3,$4,$5,$6)',[saved.id,segment.from,segment.to,segment.quotaValue,order,segment.sourceLabel]);
          }
        }
        await db.query(`insert into public.price_list_import_audit(actor_id,source_id,source_tab,brand,effective_date,previous_version_id,previous_snapshot_hash,new_version_id,new_snapshot_hash,outcome,changed_summary) values($1,$2,$3,$4,$5,$6,$7,$8,$9,'published',$10::jsonb)`,[userId,sourceId,tab.title,brand,source.effectiveDate,current?.id ?? null,current?.hash ?? null,version.id,hash,JSON.stringify({items:source.items.length})]);
        results.push({brand,status:'published'});
      }
      await db.query('release savepoint sheet_brand');
    } catch (error) {
      await db.query('rollback to savepoint sheet_brand');
      await db.query('release savepoint sheet_brand');
      const message = error instanceof Error && !('code' in error) ? error.message : 'No se pudo guardar la marca. Se conservó la versión anterior.';
      results.push({brand,status:'error',message});
    }
  }
  if (results.some(result => result.status !== 'error')) await db.query("update public.price_list_versions set status='archived',archived_at=now() where status='published_to_managers' and sheet_snapshot_hash is not null and brand=any($1::text[])",[tabs.filter(tab=>tab.hidden).map(tab=>sheetBrands[tab.title])]);
  return results;
}
