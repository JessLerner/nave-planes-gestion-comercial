import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { argentinaDate, selectCommercialPeriod } from '../utils/commercialPeriod';
import type { OperationalPeriod } from '../utils/operationalCalendar';

type CalendarContext = {
  today: string; periodId: string; periods: OperationalPeriod[]; selected: OperationalPeriod | undefined;
  activePeriod: OperationalPeriod | undefined;
  error: string | undefined; loading: boolean; version: number;
  returnToCurrent: () => void;
  selectOfficial: (period: OperationalPeriod) => void; refresh: () => void; acceptSave: (period: OperationalPeriod) => void;
  registerSelectionGuard: (guard: () => boolean) => () => void;
  confirmSelectionChange: () => boolean;
};
type Snapshot = { token: string; periods: OperationalPeriod[]; error?: string; version: number };
const Calendar = createContext<CalendarContext | null>(null);

export function OperationalCalendarProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const token = session?.access_token;
  const [today, setToday] = useState(() => argentinaDate());
  const [selectionId, setSelectionId] = useState('');
  const [refreshCount, setRefreshCount] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const generation = useRef(0);
  const selectionGuard = useRef<() => boolean>(() => true);
  const registerSelectionGuard = useCallback((guard: () => boolean) => {
    selectionGuard.current = guard;
    return () => {
      if (selectionGuard.current === guard) selectionGuard.current = () => true;
    };
  }, []);
  const confirmSelectionChange = useCallback(() => selectionGuard.current(), []);
  const currentMonth = today.slice(0, 7);

  useEffect(() => {
    const update = () => setToday(argentinaDate());
    const timer = window.setInterval(update, 60_000);
    window.addEventListener('focus', update);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', update); };
  }, []);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    let running = false;
    async function load() {
      if (running || controller.signal.aborted) return;
      running = true;
      const requestGeneration = generation.current;
      let periods: OperationalPeriod[] = [];
      let error: string | undefined;
      try {
        const response = await fetch('/api/commercial-calendar', {
          headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        ({ periods } = await response.json());
      } catch {
        error = 'No se pudo consultar el calendario.';
      } finally {
        running = false;
      }
      if (controller.signal.aborted || requestGeneration !== generation.current) return;
      setSnapshot(previous => {
        if (previous && previous.token === token && previous.error === error &&
            JSON.stringify(previous.periods) === JSON.stringify(periods)) return previous;
        return { token: token!, periods, error, version: (previous?.version ?? 0) + 1 };
      });
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    const timer = window.setInterval(onVisible, 5 * 60_000);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [token, refreshCount, today]);

  const current = snapshot?.token === token ? snapshot : undefined;
  const version = current?.version ?? 0;
  const previousVersion = useRef(0);
  useEffect(() => {
    if (previousVersion.current && version) window.dispatchEvent(new Event('naveplan:calendar-updated'));
    previousVersion.current = version;
  }, [version, today]);
  const periods = current?.periods ?? [];
  const explicitPeriod = periods.find(period => period.id === selectionId);
  const periodId = explicitPeriod?.id ?? '';
  const activePeriod = selectCommercialPeriod(currentMonth, today, periods.filter(period => !period.closed));
  const selected = selectionId ? explicitPeriod : activePeriod;
  const returnToCurrent = () => {
    if (activePeriod?.id === selected?.id || confirmSelectionChange()) setSelectionId('');
  };
  const refresh = () => setRefreshCount(value => value + 1);
  const selectOfficial = (period: OperationalPeriod) => {
    if (period.id === selected?.id || confirmSelectionChange()) setSelectionId(period.id);
  };

  return <Calendar.Provider value={{
    today, periodId, periods, selected, activePeriod, returnToCurrent,
    error: current?.error, loading: !current, version,
    selectOfficial, refresh, registerSelectionGuard, confirmSelectionChange,
    acceptSave: period => {
      generation.current += 1;
      if (token) setSnapshot(value => {
        if (value?.token !== token) return value;
        return { token, periods: [period, ...value.periods.filter(item => item.id !== period.id)]
          .sort((first, second) => second.start.localeCompare(first.start)), version: value.version + 1 };
      });
      refresh();
    },
  }}>{children}</Calendar.Provider>;
}

export function useOperationalCalendar() {
  const calendar = useContext(Calendar);
  if (!calendar) throw new Error('Falta el calendario operativo.');
  return calendar;
}
