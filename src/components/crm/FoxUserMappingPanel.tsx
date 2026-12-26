import React, { useEffect, useState } from 'react';
import { Link2, LoaderCircle, UserRoundSearch } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';

type FoxUser = { fox_user_key: string; fox_user_name: string; fox_supervisor_name?: string | null; lead_count: number; suggested_seller_id?: string | null; suggestion_id?: string; suggested_resource_name?: string; proposed_by_name?: string };
type Seller = { id: string; full_name: string; active?: boolean };
type Failure = { foxUserKey: string; message: string; canCombine: boolean };

const searchKey = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es');

function LegajoSearch({ sellers, selected, label, disabled, onChange }: {
  sellers: Seller[];
  selected?: string;
  label: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const selectedSeller = sellers.find(seller => seller.id === selected);
  const terms = searchKey(query).trim().split(/\s+/);
  const searching = terms.join('').length >= 3;
  const results = searching ? sellers.filter(seller => {
    const words = searchKey(seller.full_name).split(/\s+/);
    return terms.every(term => words.some(word => word.startsWith(term)));
  }) : [];

  return <div className="space-y-1">
    {selected && <div className="flex items-center justify-between gap-2">
      <span>{selectedSeller?.full_name ?? 'Legajo fuera del listado'}{selectedSeller?.active === false ? ' · Con baja' : ''}</span>
      <button type="button" disabled={disabled} onClick={() => { onChange(''); setQuery(''); }}
        className="text-sky-300" aria-label={`Quitar selección de ${label}`}>Quitar</button>
    </div>}
    <input type="search" value={query} disabled={disabled} onChange={event => setQuery(event.target.value)}
      aria-label={`Buscar Legajo para ${label}`} placeholder="Buscar Legajo · 3 letras"
      className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-200" />
    {searching && <div className="max-h-36 overflow-auto rounded border border-slate-700 bg-slate-950">
      {!results.length && <p className="p-2 text-slate-400">Sin coincidencias.</p>}
      {results.slice(0, 12).map(seller => <button key={seller.id} type="button" disabled={disabled}
        onClick={() => { onChange(seller.id); setQuery(''); }}
        className="block w-full px-2 py-1.5 text-left hover:bg-slate-800 focus:bg-slate-800">
        {seller.full_name}{seller.active === false ? ' · Con baja' : ''}
      </button>)}
      {results.length > 12 && <p className="p-2 text-slate-400">Escribí más letras para acotar la búsqueda.</p>}
    </div>}
  </div>;
}

export const FoxUserMappingPanel: React.FC<{ onSaved: () => void; canConfirm: boolean }> = ({ onSaved, canConfirm }) => {
  const { session } = useAuth();
  const [users, setUsers] = useState<FoxUser[]>([]);
  const [reviewUsers, setReviewUsers] = useState<FoxUser[]>([]);
  const [pendingSuggestions, setPendingSuggestions] = useState<FoxUser[]>([]);
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failures, setFailures] = useState<Record<string, Failure>>({});
  const [showReviewUsers, setShowReviewUsers] = useState(false);

  const draftKey = session?.user?.id ? `naveplan:fox-mappings:${session.user.id}` : null;
  const readDraft = () => {
    if (!draftKey) return {} as Record<string, string>;
    try { return JSON.parse(sessionStorage.getItem(draftKey) || '{}') as Record<string, string>; } catch { return {}; }
  };
  const saveDraft = (next: Record<string, string>) => {
    if (draftKey) sessionStorage.setItem(draftKey, JSON.stringify(next));
  };

  const headers = () => ({ Authorization: `Bearer ${session?.access_token || ''}` });
  const load = async (savedKeys: string[] = []) => {
    if (!session) return;
    setLoading(true);
    try {
      const response = await fetch('/api/fox-user-mappings', { headers: headers() });
      const payload = await response.json() as { success?: boolean; message?: string; unmappedUsers?: FoxUser[]; reviewUsers?: FoxUser[]; pendingSuggestions?: FoxUser[]; sellers?: Seller[] };
      if (!response.ok || !payload.success) throw new Error(payload.message || 'No se pudieron leer las asociaciones pendientes.');
      const pending = payload.unmappedUsers || [];
      setUsers(pending);
      setReviewUsers(payload.reviewUsers || []);
      setPendingSuggestions(payload.pendingSuggestions || []);
      setSellers(payload.sellers || []);
      const suggestions = Object.fromEntries(pending.filter((user) => user.suggested_seller_id).map((user) => [user.fox_user_key, user.suggested_seller_id as string]));
      const proposed = Object.fromEntries((payload.pendingSuggestions || []).filter((user) => user.suggested_seller_id).map((user) => [user.fox_user_key, user.suggested_seller_id as string]));
      const visibleKeys = new Set([...pending, ...(payload.reviewUsers || []), ...(payload.pendingSuggestions || [])].map(user => user.fox_user_key));
      setChoices(current => Object.fromEntries(Object.entries({ ...suggestions, ...proposed, ...readDraft(), ...current })
        .filter(([key]) => visibleKeys.has(key) && !savedKeys.includes(key))));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudieron leer las asociaciones pendientes.');
    } finally { setLoading(false); }
  };

  useEffect(() => { void load(); }, [session]);
  const choose = (key: string, id: string) => {
    const next = { ...choices, [key]: id };
    setChoices(next);
    saveDraft(next);
    setFailures(current => Object.fromEntries(Object.entries(current).filter(([failedKey]) => failedKey !== key)));
  };

  const save = async (combineKey?: string) => {
    const mappings = Object.entries(choices)
      .filter(([key, sellerId]) => sellerId && (!combineKey || key === combineKey))
      .map(([foxUserKey, sellerId]) => ({
        foxUserKey,
        sellerId,
        suggestionId: pendingSuggestions.find(item => item.fox_user_key === foxUserKey && item.suggested_seller_id === sellerId)?.suggestion_id,
        combine: foxUserKey === combineKey,
      }));
    if (!mappings.length) return;
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch('/api/fox-user-mappings', {
        method: 'POST',
        headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify(canConfirm ? { mappings } : { suggestions: mappings }),
      });
      const payload = await response.json() as {
        success?: boolean;
        message?: string;
        savedKeys?: string[];
        failures?: Failure[];
        suggested?: boolean;
      };
      if (!response.ok || !payload.success) throw new Error(payload.message || 'No se pudieron guardar las asociaciones.');
      const saved = payload.savedKeys ?? [];
      const rejected = payload.failures ?? [];
      const attempted = new Set(mappings.map(item => item.foxUserKey));
      setFailures(current => ({
        ...Object.fromEntries(Object.entries(current).filter(([key]) => !attempted.has(key))),
        ...Object.fromEntries(rejected.map(failure => [failure.foxUserKey, failure])),
      }));
      setMessage(`${saved.length} ${payload.suggested ? 'sugerencias enviadas' : 'asociaciones guardadas'}. ${rejected.length} con error.`);
      if (saved.length) {
        const remaining = Object.fromEntries(Object.entries(choices).filter(([key]) => !saved.includes(key)));
        saveDraft(remaining);
        setChoices(remaining);
        await load(saved);
        onSaved();
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudieron guardar las asociaciones.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <section className="rounded-xl border border-slate-800 bg-slate-900 p-4 text-xs text-slate-400">Cargando asociaciones de usuarios Fox…</section>;
  const visibleUsersByKey = new Map(users.map(user => [user.fox_user_key, user]));
  for (const user of reviewUsers) {
    if (showReviewUsers || failures[user.fox_user_key]) visibleUsersByKey.set(user.fox_user_key, user);
  }
  for (const suggestion of pendingSuggestions) {
    visibleUsersByKey.set(suggestion.fox_user_key, { ...visibleUsersByKey.get(suggestion.fox_user_key), ...suggestion });
  }
  const visibleUsers = [...visibleUsersByKey.values()];
  if (!visibleUsers.length && !reviewUsers.length && !message) return null;
  return (
    <section className="rounded-xl border border-sky-500/25 bg-sky-500/5 p-4">
      <div className="flex items-center gap-2">
        <Link2 className="h-4 w-4 text-sky-300" />
        <h3 className="text-sm font-bold text-white">{canConfirm ? 'Asociar usuarios de Fox a la nómina' : 'Sugerir asociación de usuario Fox'}</h3>
      </div>
      {canConfirm && reviewUsers.length > 0 && (
        <button type="button" onClick={() => setShowReviewUsers(current => !current)}
          className="mt-3 inline-flex items-center gap-1.5 rounded border border-amber-500/40 px-2.5 py-1.5 text-xs text-amber-200">
          <UserRoundSearch className="h-3.5 w-3.5" />
          {showReviewUsers ? 'Ocultar usuarios a revisar' : `Revisar usuarios con baja (${reviewUsers.length})`}
        </button>
      )}
      {visibleUsers.length > 0 && <div className="mt-4 max-h-80 overflow-auto rounded border border-slate-800">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-slate-950 text-[10px] uppercase tracking-wide text-slate-400">
            <tr><th className="p-2.5">Usuario Fox</th><th className="p-2.5">Supervisor histórico Fox</th><th className="p-2.5 text-right">Leads</th><th className="p-2.5">Legajo NAVE.Plan</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {visibleUsers.map(user => {
              const key = user.fox_user_key;
              const label = user.fox_user_name || key;
              const failure = failures[key];
              return <tr key={key}>
                <td className="p-2.5 text-slate-200">{label}
                  {user.proposed_by_name && <span className="block text-amber-200">Sugerido por {user.proposed_by_name}</span>}
                </td>
                <td className="p-2.5 text-slate-400">{user.fox_supervisor_name || 'Sin dato'}</td>
                <td className="p-2.5 text-right font-mono text-slate-400">{user.lead_count?.toLocaleString('es-AR') ?? '—'}</td>
                <td className="w-1/2 p-2.5 text-slate-200">
                  <LegajoSearch sellers={sellers} selected={choices[key]} label={label} disabled={saving} onChange={id => choose(key, id)} />
                  {failure && <p role="alert" className="mt-1 text-amber-200">{failure.message}</p>}
                  {canConfirm && failure?.canCombine && <button type="button" disabled={saving} onClick={() => void save(key)}
                    className="mt-1 rounded border border-amber-500/40 px-2 py-1 text-amber-200">Combinar usuarios Fox</button>}
                </td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>}
      {message && <p role="status" className="mt-3 text-xs text-slate-300">{message}</p>}
      {visibleUsers.length > 0 && <div className="mt-3 flex justify-end">
        <button type="button" disabled={saving || !Object.values(choices).some(Boolean)} onClick={() => void save()}
          className="inline-flex items-center gap-2 rounded bg-sky-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
          {saving && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
          {canConfirm ? 'Confirmar asociaciones seleccionadas' : 'Enviar sugerencias a Administración'}
        </button>
      </div>}
    </section>
  );
};
