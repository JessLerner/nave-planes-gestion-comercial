import type { ApiRequest, ApiResponse } from './lib/http';
import { databasePool } from './lib/database';
import { getOperationalRole, verifySupabaseAccessToken } from './session';
import { reviewTransaction, ReviewConflict, validInput } from './lib/seller-source-review';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');

export default async function handler(req: ApiRequest, res: ApiResponse) {
  const fail=(status:number,message:string)=>res.status(status).json({success:false,message});
  if (req.method!=='GET' && req.method!=='POST') return fail(405,'Método no permitido.');
  const input = req.method==='POST' ? req.body : undefined;
  if (req.method==='POST' && !validInput(input)) return fail(400,'Revisá la selección y el período.');
  try {
    const user=await verifySupabaseAccessToken(req);
    if (!user) return fail(401,'Iniciá sesión de nuevo.');
    if (await getOperationalRole(user.id)!=='admin') return fail(403,'Sólo Administración General puede revisar equivalencias.');
    const url=process.env.SUPABASE_URL;
    const key=process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
    const auth=req.headers?.authorization;
    if (!url || !key || !auth) return fail(503,'Conexión al Parte Diario no disponible.');
    const result=await fetch(new URL('/functions/v1/parte-diario-sellers',url),{
      headers:{apikey:key,authorization:Array.isArray(auth)?auth[0]:auth},redirect:'manual',signal:AbortSignal.timeout(35000)
    });
    if (result.status===409) return fail(409,'Hay identificadores de venta repetidos en el Parte Diario.');
    if (!result.ok) return fail(502,'No se pudo verificar el Parte Diario. Volvé a intentar en unos minutos.');
    const payload=await result.json();
    if (!Array.isArray(payload?.records)||!Number.isSafeInteger(payload.skipped)) return fail(502,'Respuesta de origen inválida.');
    const db=await pool.connect();
    try {
      const outcome=await reviewTransaction(db,user.id,payload.records,validInput(input)?input:undefined);
      return res.status(200).json({success:true,...outcome,skipped:payload.skipped});
    } finally {
      db.release();
    }
  } catch(error) {
    if (error instanceof ReviewConflict || ['23505','40001','55P03','40P01'].includes((error as {code?:string}).code??'')) {
      return fail(409,'Cambió el Parte, la nómina o una equivalencia. Revisá la selección actualizada.');
    }
    return fail(503,'No se pudo completar la revisión. Consultá el estado antes de reintentar.');
  }
}
