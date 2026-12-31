import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { argentinaDate, commercialMonthBounds, selectCommercialPeriod } from '../utils/commercialPeriod';
import type { OperationalPeriod } from '../utils/operationalCalendar';

type CalendarContext = {
  today: string; month: string; periodId: string; periods: OperationalPeriod[]; selected: OperationalPeriod | undefined;
  activePeriod: OperationalPeriod | undefined;
  error: string | undefined; loading: boolean; version: number;
  returnToCurrent: () => void;
  setMonth: (month: string) => void; setPeriodId: (id: string) => void;
  selectOfficial: (period: OperationalPeriod) => void; refresh: () => void; acceptSave: (period: OperationalPeriod) => void;
};
const Calendar = createContext<CalendarContext | null>(null);

export function OperationalCalendarProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const token = session?.access_token;
  const [today, setToday] = useState(() => argentinaDate());
  const [monthChoice, setMonthChoice] = useState('');
  const [selectionId, setSelectionId] = useState('');
  const [version, setVersion] = useState(0);
  const [snapshot, setSnapshot] = useState<{ token: string; periods: OperationalPeriod[]; error?: string }>();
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
    fetch('/api/commercial-calendar', {
      headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error('No se pudo consultar el calendario.');
      const data = await response.json() as { periods: OperationalPeriod[] };
      if (!controller.signal.aborted) setSnapshot({ token, periods: data.periods });
    }).catch(() => {
      if (!controller.signal.aborted) setSnapshot({ token, periods: [], error: 'No se pudo consultar el calendario.' });
    });
    return () => controller.abort();
  }, [token, version, today]);

  const current = snapshot?.token === token ? snapshot : undefined;
  const periods = current?.periods ?? [];
  const explicitPeriod = periods.find(period => period.id === selectionId);
  const month = monthChoice || (explicitPeriod && !(explicitPeriod.start <= today && today <= explicitPeriod.end)
    ? explicitPeriod.start.slice(0, 7) : currentMonth);
  const bounds = commercialMonthBounds(month);
  const candidates = bounds ? periods.filter(period => period.start <= bounds.end && period.end >= bounds.start) : [];
  const periodId = selectionId === 'calendar' ? selectionId : explicitPeriod?.id ?? '';
  const activePeriod = selectCommercialPeriod(currentMonth, today, periods);
  const selected = selectionId ? explicitPeriod
    : monthChoice ? selectCommercialPeriod(month, today, candidates) : activePeriod;
  const returnToCurrent = () => { setMonthChoice(''); setSelectionId(''); };
  const refresh = () => setVersion(value => value + 1);
  const selectOfficial = (period: OperationalPeriod) => {
    setMonthChoice('');
    setSelectionId(period.id);
  };

  return <Calendar.Provider value={{
    today, month, periodId, periods, selected, activePeriod, returnToCurrent,
    error: current?.error, loading: !current, version,
    setMonth: month => { setMonthChoice(month); setSelectionId(''); },
    setPeriodId: id => setSelectionId(id), selectOfficial, refresh,
    acceptSave: period => {
      if (token) setSnapshot(value => {
        if (value?.token !== token) return value;
        return { token, periods: [period, ...value.periods.filter(item => item.id !== period.id)]
          .sort((first, second) => second.start.localeCompare(first.start)) };
      });
      window.dispatchEvent(new Event('naveplan:calendar-updated'));
      refresh();
    },
  }}>{children}</Calendar.Provider>;
}

export function useOperationalCalendar() {
  const calendar = useContext(Calendar);
  if (!calendar) throw new Error('Falta el calendario operativo.');
  return calendar;
}
