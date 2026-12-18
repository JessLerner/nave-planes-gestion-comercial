import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { argentinaDate, commercialMonthBounds, selectCommercialPeriod } from '../utils/commercialPeriod';
import type { OperationalPeriod } from '../utils/operationalCalendar';

type CalendarContext = {
  today: string; month: string; periodId: string; periods: OperationalPeriod[]; selected: OperationalPeriod | undefined;
  error: string | undefined; loading: boolean; version: number;
  setMonth: (month: string) => void; setPeriodId: (id: string) => void;
  selectOfficial: (period: OperationalPeriod) => void; refresh: () => void; acceptSave: (period: OperationalPeriod) => void;
};
const Calendar = createContext<CalendarContext | null>(null);

export function OperationalCalendarProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const token = session?.access_token;
  const [today, setToday] = useState(() => argentinaDate());
  const [monthChoice, setMonthChoice] = useState('');
  const [selection, setSelection] = useState<{ month: string; id: string }>();
  const [version, setVersion] = useState(0);
  const [snapshot, setSnapshot] = useState<{ token: string; periods: OperationalPeriod[]; error?: string }>();
  const month = monthChoice || today.slice(0, 7);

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
  const bounds = commercialMonthBounds(month);
  const candidates = bounds ? periods.filter(period => period.start <= bounds.end && period.end >= bounds.start) : [];
  const selectionId = selection?.month === month ? selection.id : '';
  const periodId = selectionId === 'calendar' || candidates.some(period => period.id === selectionId) ? selectionId : '';
  const selected = selectCommercialPeriod(month, today, candidates, periodId || undefined);
  const refresh = () => setVersion(value => value + 1);
  const selectOfficial = (period: OperationalPeriod) => {
    const current = today.slice(0, 7);
    const selectedMonth = period.start.slice(0, 7) <= current && current <= period.end.slice(0, 7) ? current : period.start.slice(0, 7);
    setMonthChoice(selectedMonth);
    setSelection({ month: selectedMonth, id: period.id });
  };

  return <Calendar.Provider value={{
    today, month, periodId, periods, selected, error: current?.error, loading: !current, version,
    setMonth: month => { setMonthChoice(month); setSelection(undefined); },
    setPeriodId: id => setSelection({ month, id }), selectOfficial, refresh,
    acceptSave: period => {
      if (token) setSnapshot(value => ({ token, periods: [period, ...(value?.periods ?? []).filter(item => item.id !== period.id)] }));
      selectOfficial(period);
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
