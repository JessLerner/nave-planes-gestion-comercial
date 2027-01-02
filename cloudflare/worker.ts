import { checkScoringSession } from '../api/lib/scoring-auth';
type LegacyRequest = {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
};

type LegacyResponse = {
  status: (code: number) => LegacyResponse;
  json: (body: unknown) => LegacyResponse;
};

import { acceptScoringSnapshot, type ScoringSnapshotStore } from '../api/lib/scoring-snapshot';

type LegacyHandler = (request: LegacyRequest, response: LegacyResponse, scoringStore?: ScoringSnapshotStore) => unknown | Promise<unknown>;

type Environment = {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  HYPERDRIVE?: { connectionString: string };
  DATABASE_URL?: string;
  POSTGRES_URL?: string;
  PRICE_SHEETS_SPREADSHEET_ID?: string;
  PRICE_SHEETS_BRIDGE_MODE?: string;
  LISTAS_BACKUP_WEB_APP_URL?: string;
  LISTAS_BACKUP_HMAC?: string;
  LISTAS_MANUAL_WEB_APP_URL?: string;
  LISTAS_READER_HMAC?: string;
  SUPABASE_URL?: string;
  FOX_CONNECTOR_DEVICES?: string;
  SUPABASE_ANON_KEY?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  PUBLIC_APP_URL?: string;
  SCORING_SHEETS_CONFIG?: string;
  SCORING_GOOGLE_EMAIL?: string;
  SCORING_GOOGLE_KEY?: string;
  SCORING_SNAPSHOT_KV?: ScoringSnapshotStore;
  SCORING_SNAPSHOT_SHA256?: string;
  APP_CONTROL_VENTAS_URL?: string;
  NAVE_VENTAS_EXPORT_TOKEN?: string;
  NAVE_PARTE_DIARIO_WRITE_ENABLED?: string;
  NAVE_CANTADAS_SYNC_ENABLED?: string;
  NAVE_CANTADAS_EDIT_ENABLED?: string;
  NAVE_CANTADAS_DELETE_ENABLED?: string;
  NAVE_CANTADAS_WRITE_TOKEN?: string;
  NAVE_CANTADAS_DELETE_TOKEN?: string;
  NAVE_CANTADAS_ANNUL_ENABLED?: string;
};

const handlers: Record<string, () => Promise<{ default: unknown }>> = {
  '/api/fox-connector': () => import('../api/fox-connector'),
  '/api/fox-leads-import': () => import('../api/fox-leads-import'),
  '/api/fox-leads-metrics': () => import('../api/fox-leads-metrics'),
  '/api/fox-monthly-history': () => import('../api/fox-monthly-history'),
  '/api/fox-user-mappings': () => import('../api/fox-user-mappings'),
  '/api/hr-import': () => import('../api/hr-import'),
  '/api/access-users': () => import('../api/access-users'),
  '/api/incorporation-requests': () => import('../api/incorporation-requests'),
  '/api/incorporation-documents': () => import('../api/incorporation-documents'),
  '/api/incorporation-drafts': () => import('../api/incorporation-drafts'),
  '/api/incorporation-hr-direct': () => import('../api/incorporation-hr-direct'),
  '/api/incorporation-decisions': () => import('../api/incorporation-decisions'),
  '/api/staff-departure-notices': () => import('../api/staff-departure-notices'),
  '/api/staff-departure-documents': () => import('../api/staff-departure-documents'),
  '/api/staff-departure-decisions': () => import('../api/staff-departure-decisions'),
  '/api/commercial-calendar': () => import('../api/commercial-calendar'),
  '/api/commercial-goals': () => import('../api/commercial-goals'),
  '/api/commercial-performance': () => import('../api/commercial-performance'),
  '/api/operational-data': () => import('../api/operational-data'),
  '/api/presentation-ingestion-diagnostic': () => import('../api/presentation-ingestion-diagnostic'),
  '/api/presentation-sales': () => import('../api/presentation-sales'),
  '/api/operations': () => import('../api/operations'),
  '/api/parte-diario': () => import('../api/parte-diario'),
  '/api/cantadas': () => import('../api/cantadas'),
  '/api/seller-source-review': () => import('../api/seller-source-review'),
  '/api/price-lists': () => import('../api/price-lists'),
  '/api/public-config': () => import('../api/public-config'),
  '/api/resource-update': () => import('../api/resource-update'),
  '/api/resources-directory': () => import('../api/resources-directory'),
  '/api/session': () => import('../api/session'),
  '/api/wage-advances': () => import('../api/wage-advances'),
};

// These endpoints belong only to the local Express prototype. They must not
// fall through to the SPA in the deployed Worker, where a direct /api request
// could otherwise receive index.html and look like a valid integration.
function isLegacyLocalEtlPath(path: string) {
  return path === '/api/data'
    || path.startsWith('/api/data/')
    || path.startsWith('/api/connectors/')
    || ['/api/ingest', '/api/stream', '/api/records', '/api/sync-logs', '/api/stats', '/api/config', '/api/reset-demo', '/api/export'].includes(path);
}

function configureLegacyEnvironment(environment: Environment) {
  // The existing API modules create their pg pools on import. Setting these
  // values first lets them run unchanged while Hyperdrive keeps the direct
  // database credential outside the deployed Worker code.
  const connectionString = environment.HYPERDRIVE?.connectionString || environment.POSTGRES_URL || environment.DATABASE_URL;
  if (connectionString) {
    process.env.DATABASE_URL = connectionString;
    process.env.POSTGRES_URL = connectionString;
    process.env.CLOUDFLARE_HYPERDRIVE = environment.HYPERDRIVE?.connectionString ? 'true' : '';
  }
  for (const key of ['PRICE_SHEETS_SPREADSHEET_ID','PRICE_SHEETS_BRIDGE_MODE','LISTAS_MANUAL_WEB_APP_URL','LISTAS_READER_HMAC','LISTAS_BACKUP_WEB_APP_URL','LISTAS_BACKUP_HMAC'] as const) {
    if (environment[key]) process.env[key] = environment[key];
  }
  if (environment.SUPABASE_URL) process.env.SUPABASE_URL = environment.SUPABASE_URL;
  const key = environment.SUPABASE_PUBLISHABLE_KEY || environment.SUPABASE_ANON_KEY;
  if (key) {
    process.env.SUPABASE_PUBLISHABLE_KEY = key;
    process.env.SUPABASE_ANON_KEY = environment.SUPABASE_ANON_KEY || key;
  }
  if (environment.SUPABASE_SERVICE_ROLE_KEY) process.env.SUPABASE_SERVICE_ROLE_KEY = environment.SUPABASE_SERVICE_ROLE_KEY;
  if (environment.PUBLIC_APP_URL) process.env.PUBLIC_APP_URL = environment.PUBLIC_APP_URL;
  process.env.FOX_CONNECTOR_DEVICES = environment.FOX_CONNECTOR_DEVICES ?? '';
  process.env.SCORING_SHEETS_CONFIG = environment.SCORING_SHEETS_CONFIG ?? '';
  process.env.SCORING_GOOGLE_EMAIL = environment.SCORING_GOOGLE_EMAIL ?? '';
  process.env.SCORING_GOOGLE_KEY = environment.SCORING_GOOGLE_KEY ?? '';
  process.env.APP_CONTROL_VENTAS_URL = environment.APP_CONTROL_VENTAS_URL ?? '';
  process.env.NAVE_VENTAS_EXPORT_TOKEN = environment.NAVE_VENTAS_EXPORT_TOKEN ?? '';
  process.env.NAVE_PARTE_DIARIO_WRITE_ENABLED = environment.NAVE_PARTE_DIARIO_WRITE_ENABLED ?? '';
  process.env.NAVE_CANTADAS_EDIT_ENABLED = environment.NAVE_CANTADAS_EDIT_ENABLED ?? '';
  process.env.NAVE_CANTADAS_SYNC_ENABLED = environment.NAVE_CANTADAS_SYNC_ENABLED ?? '';
  process.env.NAVE_CANTADAS_DELETE_ENABLED = environment.NAVE_CANTADAS_DELETE_ENABLED ?? '';
  process.env.NAVE_CANTADAS_WRITE_TOKEN = environment.NAVE_CANTADAS_WRITE_TOKEN ?? '';
  process.env.NAVE_CANTADAS_DELETE_TOKEN = environment.NAVE_CANTADAS_DELETE_TOKEN ?? '';
  process.env.NAVE_CANTADAS_ANNUL_ENABLED = environment.NAVE_CANTADAS_ANNUL_ENABLED ?? '';
}

async function bodyFor(request: Request) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return undefined;
  const type = request.headers.get('content-type') || '';
  if (!type.includes('application/json')) return undefined;
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

async function runLegacyHandler(request: Request, handler: LegacyHandler, scoringStore?: ScoringSnapshotStore): Promise<Response> {
  const url = new URL(request.url);
  const query = Object.fromEntries(url.searchParams.entries());
  const headers = Object.fromEntries(request.headers.entries());
  const legacyRequest: LegacyRequest = { method: request.method, headers, query, body: await bodyFor(request) };
  let status = 200;
  let sent: Response | undefined;
  const response: LegacyResponse = {
    status(code) { status = code; return response; },
    json(body) {
      sent = new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
      return response;
    },
  };
  await handler(legacyRequest, response, scoringStore);
  return sent || new Response(JSON.stringify({ success: false, message: 'La API no emitió respuesta.' }), { status: 500, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

async function assetOrSpa(request: Request, environment: Environment) {
  const asset = await environment.ASSETS.fetch(request);
  // Direct navigation can omit Accept: text/html (for example, embedded local
  // browsers). A non-API GET is still a SPA route and must receive index.html.
  if (asset.status === 404 && (request.method === 'GET' || request.method === 'HEAD')) {
    return environment.ASSETS.fetch(new Request(new URL('/index.html', request.url), {
      method: request.method,
      headers: request.headers,
    }));
  }
  return asset;
}

export default {
  async scheduled(_event: unknown, environment: Environment): Promise<void> {
    if (environment.NAVE_CANTADAS_SYNC_ENABLED !== 'true') return;
    const endpoint = environment.APP_CONTROL_VENTAS_URL;
    const exportToken = environment.NAVE_VENTAS_EXPORT_TOKEN;
    if (!endpoint || !exportToken) throw Error('cantadas_sync_not_configured');
    configureLegacyEnvironment(environment);
    const { reconcileCantadas } = await import('../api/lib/cantadas-sync');
    try {
      await reconcileCantadas({ endpoint, exportToken });
    } catch (error) {
      if (error instanceof Error && error.message === 'sync_busy') return;
      // Scheduled logs must not emit PostgreSQL details or source rows.
      if (error instanceof Error && /^cantadas_sync_[a-z]+(?:_[A-Za-z0-9_]+)?$/.test(error.message)) throw error;
      throw Error('cantadas_sync_failed');
    }
  },
  async fetch(request: Request, environment: Environment): Promise<Response> {
    const path = new URL(request.url).pathname.replace(/\/$/, '') || '/';
    if (path === '/api/internal/scoring-snapshot') {
      try {
        return await acceptScoringSnapshot(request, environment.SCORING_SNAPSHOT_KV, environment.SCORING_SNAPSHOT_SHA256);
      } catch {
        return new Response(null, { status: 503 });
      }
    }
    if (isLegacyLocalEtlPath(path)) {
      return Response.json({ success: false, message: 'Esta ruta ETL sólo existe en el entorno local aislado.' }, { status: 404 });
    }
    if (path === '/api/price-sheet-bridge') return new Response(null,{status:404});
    if (path === '/api/presentation-sales/contract-front' || path === '/api/presentation-sales/confirm' || path === '/api/presentation-sales/return-to-draft' || path === '/api/presentation-sales/documents' || path === '/api/presentation-sales/dossier' || path === '/api/presentation-sales/replacement') {
      configureLegacyEnvironment(environment);
      try {
        const { contractFront, confirmPresentation, presentationDocument, downloadPresentationPdf, returnPresentationToDraft, startPresentationReplacement } = await import('../api/presentation-sales');
        if (path.endsWith('/return-to-draft')) return await returnPresentationToDraft(request);
        if (path.endsWith('/replacement')) return await startPresentationReplacement(request);
        if (path.endsWith('/dossier')) return await downloadPresentationPdf(request, Boolean(environment.HYPERDRIVE?.connectionString));
        return await (path.endsWith('/confirm') ? confirmPresentation(request)
          : path.endsWith('/documents') ? presentationDocument(request) : contractFront(request));
      } catch {
        return Response.json({ message: 'No se pudo procesar la solicitud de Presentaciones.' }, {
          status: 503, headers: { 'Cache-Control': 'private, no-store' },
        });
      }
    }
    const loader = handlers[path];
    if (!loader) return assetOrSpa(request, environment);

    configureLegacyEnvironment(environment);
    if (!process.env.DATABASE_URL && path !== '/api/public-config') {
      return Response.json({ success: false, message: 'La conexión operativa no está configurada.' }, { status: 503 });
    }
    try {
      // The Fox device route owns its scoped authentication. All other operational
      // handlers still require their existing Supabase session and role.
      if (path !== '/api/session' && path !== '/api/public-config' && path !== '/api/fox-connector') {
        const { verifySupabaseAccessToken, getOperationalRole } = await import('../api/session');
        const authRequest = { headers: { authorization: request.headers.get('authorization') || '' } };
        const scoringView = path === '/api/operational-data' &&
          new URL(request.url).searchParams.getAll('view').at(-1) === 'scoring';
        const checked = scoringView ? await checkScoringSession(authRequest) : undefined;
        if (checked && checked.status !== 200) {
          return Response.json({ success: false }, { status: checked.status });
        }
        const actor = checked?.status === 200 ? checked : await verifySupabaseAccessToken(authRequest);
        if (!actor) return Response.json({ success: false }, { status: 401 });
        const { canUseOperationalEndpoint } = await import('../src/security/accountRoles');
        if (!canUseOperationalEndpoint(await getOperationalRole(actor.id), path)) {
          return Response.json({ success: false, message: 'Sin permiso para esta operación.' }, { status: 403 });
        }
      }
      const externalStore = environment.SCORING_SNAPSHOT_KV;
      const presentationView = path === '/api/presentation-sales' ? new URL(request.url).searchParams.getAll('view').at(-1) : undefined;
      if (externalStore && request.method === 'GET' && presentationView === 'external') {
        const { default: presentationHandler, createExternalPresentationSource } = await import('../api/presentation-sales');
        const source = createExternalPresentationSource(externalStore);
        return await runLegacyHandler(request, (req, res) => presentationHandler(req, res, source));
      }
      const { default: handler } = await loader();
      return await runLegacyHandler(request, handler as LegacyHandler,
        (path === '/api/operational-data' || path === '/api/commercial-performance') ? environment.SCORING_SNAPSHOT_KV : undefined);
    } catch (error) {
      console.error(`Cloudflare API error at ${path}`, error);
      return Response.json({ success: false, message: 'No se pudo procesar la operación.' }, { status: 500 });
    }
  },
};
