import { useEffect } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { parseFoxLeadReport } from '../../services/fox/parseFoxLeadReport';
import { confirmFoxReport, submitFoxReport } from '../../services/fox/submitFoxReport';

/** Receives the connector's in-memory file only in an authenticated app tab. */
export function FoxExtensionBridge() {
  const { session, user } = useAuth();
  useEffect(() => {
    if (!session || !user || !['admin', 'direccion'].includes(user.role)) return;
    let busy = false;
    const reply = (id: string, result: Record<string, unknown>) => window.postMessage({ type:'navefox:import-result', id, ...result }, window.location.origin);
    const listener = (event: MessageEvent) => {
      const data = event.data;
      if (event.source !== window || event.origin !== window.location.origin || typeof data?.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(data.id)) return;
      if (data.type === 'navefox:probe-app') { reply(data.id, {success:true, ready:true}); return; }
      if (data.type !== 'navefox:import-report') return;
      if (busy) { reply(data.id, { success:false, message:'Ya hay una importación en curso.' }); return; }
      if (typeof data.base64 !== 'string' || data.base64.length > 28 * 1024 * 1024 || typeof data.periodStart !== 'string' || typeof data.periodEnd !== 'string' || typeof data.extractedAt !== 'string') {
        reply(data.id, { success:false, message:'El reporte recibido no es válido.' }); return;
      }
      busy = true;
      void (async () => {
        try {
          const binary = atob(data.base64);
          const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
          const file = new File([bytes], 'reporte-fox.xls');
          const preview = await parseFoxLeadReport(file);
          const result = await submitFoxReport({accessToken:session.access_token, snapshotDate:data.periodEnd, periodStart:data.periodStart, extractedAt:data.extractedAt, fileName:file.name, preview});
          if (!result.runId || !(await confirmFoxReport(session.access_token, result.runId))) throw new Error('Importación sin confirmación del corte vigente.');
          reply(data.id, { success:true, stored:result.stored, runId:result.runId, repeated:result.repeated });
        } catch {
          reply(data.id, { success:false, message:'No se confirmó la importación. Verificá el último corte antes de reintentar.' });
        } finally { busy = false; }
      })();
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [session, user]);
  return null;
}
