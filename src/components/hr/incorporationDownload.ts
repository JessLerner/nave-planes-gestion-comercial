type DocumentRef = { document_kind:string; storage_path:string };
type Sign = (bucket:string,path:string,ttl:number)=>Promise<string | undefined>;

export async function privateDocumentUrl(
  id:string, doc:DocumentRef, read:(path:string)=>Promise<{data:DocumentRef[]}>, sign:Sign,
) {
  const denied = new Error('No se pudo autorizar la descarga.');
  if (!id || !doc.storage_path.startsWith(`incorporations/${id}/`)) throw denied;
  const {data} = await read(`/api/incorporation-documents?request_id=${encodeURIComponent(id)}`);
  const current = data.find(row=>row.document_kind===doc.document_kind && row.storage_path===doc.storage_path);
  if (!current) throw denied;
  const url = await sign('rrhh-legajos',current.storage_path,60);
  if (!url) throw denied;
  return url;
}
