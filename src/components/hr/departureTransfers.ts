export async function activeDirectory<T extends {id:string}>(api:(path:string)=>Promise<any>):Promise<T[]> {
  const rows:T[] = [];
  for (let page=1; ; page++) {
    const {data} = await api(`/api/resources-directory?status=active&page=${page}&size=100`);
    if (!Array.isArray(data?.rows) || data.page !== page || !Number.isSafeInteger(data.total))
      throw new Error('Directorio inválido.');
    rows.push(...data.rows);
    if (rows.length === data.total && new Set(rows.map(row=>row.id)).size === rows.length) return rows;
    if (!data.rows.length || rows.length >= data.total) throw new Error('Directorio incompleto.');
  }
}

// Keep only in memory. The document endpoint upserts by notice, including after a lost response.
export async function registerUpload(pending:Map<string,string>, id:string, upload:()=>Promise<string>, register:(path:string)=>Promise<unknown>) {
  const path = pending.get(id) ?? await upload();
  pending.set(id,path);
  try {
    await register(path);
  } catch {
    throw new Error('No se confirmó el registro del adjunto. Volvé a guardar el borrador sin salir del panel para recuperar la carga.');
  }
  pending.delete(id);
  return path;
}
