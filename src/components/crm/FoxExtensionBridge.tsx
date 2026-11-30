import { useEffect } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { importConnectorReport } from '../../services/fox/connectorImport';

// Same-origin postMessage does not authenticate the sending extension. Keep
// the bridge inert until an authenticated connector channel is implemented.
const trustedConnectorValidated = false;

/** Receives the connector's in-memory file only in an authenticated app tab. */
export function FoxExtensionBridge() {
  const { session, user } = useAuth();
  useEffect(() => {
    if (!trustedConnectorValidated || !session || !user || !['admin', 'direccion'].includes(user.role)) return;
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
          const result = await importConnectorReport({accessToken:session.access_token,base64:data.base64,periodStart:data.periodStart,periodEnd:data.periodEnd,extractedAt:data.extractedAt});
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
