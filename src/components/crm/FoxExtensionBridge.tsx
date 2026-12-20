import { useEffect } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { importConnectorReport } from '../../services/fox/connectorImport';
import { matchingPersistedCut } from '../../services/fox/connectorReconciliation';

// Derived from the public key in the connector manifest; never accepts an arbitrary extension.
const CONNECTOR_ID = 'bldpnblpnalnocbbkppfdcjaodcjejdg';
const APP_ORIGIN = 'https://gestioncomercial.naveplan.workers.dev';
type Port = { postMessage: (message: unknown) => void; disconnect: () => void; onMessage: { addListener: (fn: (message: any) => void) => void }; onDisconnect: { addListener: (fn: () => void) => void } };
type ChromeRuntime = { connect: (id: string, options: {name: string}) => Port; lastError?: unknown };

export function FoxExtensionBridge() {
  const { session, user } = useAuth();
  useEffect(() => {
    if (location.origin !== APP_ORIGIN || !session || !user || !['admin', 'direccion'].includes(user.role)) return;
    const runtime = (globalThis as unknown as {chrome?: {runtime?: ChromeRuntime}}).chrome?.runtime;
    if (!runtime?.connect) return;
    let disposed = false;
    let busy = false;
    let port: Port | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      if (disposed) return;
      try {
        const current = runtime.connect(CONNECTOR_ID, {name:'navefox-v1'});
        port = current;
        current.onDisconnect.addListener(() => {
          void runtime.lastError;
          if (!disposed) retry = setTimeout(connect, 5000);
        });
        current.onMessage.addListener((data) => {
          if (typeof data?.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(data.id)) return;
          const sessionValid = () => !!session.expires_at && session.expires_at * 1000 > Date.now() + 5000;
          if (data.type === 'navefox:health') { current.postMessage({type:'navefox:health-result',id:data.id,ready:sessionValid(),autoDaySupported:true}); return; }
          if (data.type === 'navefox:check-persisted') {
            void (async () => {
              let found = false, stored = 0, importedAt: string | undefined;
              try {
                if (!sessionValid()) throw new Error('expired');
                const response = await fetch('/api/fox-leads-metrics', {headers:{Authorization:`Bearer ${session.access_token}`}});
                if (!response.ok) throw new Error('unavailable');
                ({found,stored,importedAt} = matchingPersistedCut(await response.json(), data));
              } catch { /* unverifiable outcomes remain blocked */ }
              try { current.postMessage({type:'navefox:persisted-result',id:data.id,found,stored,importedAt}); } catch { /* remain blocked */ }
            })();
            return;
          }
          if (data.type !== 'navefox:import-report') return;
          const reply = (result: Record<string, unknown>) => { try { current.postMessage({type:'navefox:import-result', id:data.id, ...result}); } catch { /* outcome remains unknown */ } };
          if (!sessionValid()) { reply({success:false, message:'Sesión de NAVE.Plan vencida.'}); return; }
          if (busy) { reply({success:false, message:'Ya hay una importación en curso.'}); return; }
          if (typeof data.base64 !== 'string' || data.base64.length > 28 * 1024 * 1024 || typeof data.periodStart !== 'string' || typeof data.periodEnd !== 'string' || typeof data.extractedAt !== 'string') {
            reply({success:false, message:'El reporte recibido no es válido.'}); return;
          }
          if (data.reportMode !== undefined && data.reportMode !== 'official_month' && data.reportMode !== 'custom') { reply({success:false,message:'Modo de reporte inválido.'}); return; }
          busy = true;
          void importConnectorReport({accessToken:session.access_token,base64:data.base64,periodStart:data.periodStart,periodEnd:data.periodEnd,extractedAt:data.extractedAt,reportMode:data.reportMode,autoDay:data.autoDay})
            .then(result => reply({success:true, stored:result.stored, runId:result.runId, repeated:result.repeated,alreadyCovered:result.alreadyCovered}))
            .catch(() => reply({success:false, message:'No se confirmó la importación. Verificá el último corte antes de reintentar.'}))
            .finally(() => { busy = false; });
        });
      } catch { if (!disposed) retry = setTimeout(connect, 5000); }
    };
    connect();
    return () => { disposed = true; if (retry) clearTimeout(retry); port?.disconnect(); };
  }, [session, user]);
  return null;
}
