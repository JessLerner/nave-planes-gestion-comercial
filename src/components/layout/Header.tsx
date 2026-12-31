import { ACCOUNT_ROLE_LABELS } from '../../security/accountRoles';
import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import {
  RefreshCw,
  UserCheck,
  ShieldAlert,
  ChevronDown,
  Building2,
  Calendar,
  Layers,
  Settings,
  ExternalLink,
  Bell,
  Clock3,
  LogOut,
} from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { formatOperationalDate, periodState } from '../../utils/operationalCalendar';
import { AccountSettingsModal } from '../../auth/AccountSettingsModal';

interface HeaderProps {
  activeTab: string;
  onOpenCalendarConfig: () => void;
  onToggleMobileSidebar: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  onOpenCalendarConfig,
  onToggleMobileSidebar,
}) => {
  const {
    currentUser,
    authorizedTeams,
    selectedTeamId,
    setSelectedTeamId,
    isSyncingDataExtractor,
    syncDataExtractor,
    lastSyncTime,
    wageAdvances,
    sellers,
  } = useApp();
  const { signOut } = useAuth();
  const { selected, today, loading, error } = useOperationalCalendar();

  const [showNotifications, setShowNotifications] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showAccountSettings, setShowAccountSettings] = useState(false);

  const getBreadcrumbTitle = () => {
    switch (activeTab) {
      case 'pacing':
        return 'Control Comercial & Pacing';
      case 'crm':
        return 'CRM, Marketing & Reparto de Datos';
      case 'operations':
        return 'Operaciones & Auditoría de Scoring';
      case 'operations-parte-diario':
        return 'Operaciones & Scoring / Parte Diario';
      case 'operations-cantadas':
        return 'Operaciones & Scoring / OP Cantadas';
      case 'operations-cantadas-reconciliation':
        return 'Operaciones & Scoring / Conciliación de ventas';
      case 'operations-presentations':
        return 'Operaciones & Scoring / Presentaciones';
      case 'operations-scoring':
        return 'Operaciones & Scoring / Scoring';
      case 'prices':
        return 'Listas de Precios & Modelos';
      case 'hr':
        return 'Recursos Humanos & Adelantos de Sueldo';
      case 'hr-incorporations':
        return 'RRHH & Adelantos / Incorporaciones';
      case 'hr-departures':
        return 'RRHH & Adelantos / Avisos de baja';
      case 'hr-advances':
        return 'RRHH & Adelantos / Adelantos de Sueldo';
      case 'hr-legajos':
        return 'RRHH & Adelantos / Legajos';
      case 'hr-turnover':
        return 'RRHH & Adelantos / Métricas de Rotación & Permanencia';
      case 'cartera':
        return 'Control de Cartera, Mora & Agrupamiento';
      case 'database':
        return 'Bases de Datos & Conectores ETL';
      case 'extractor':
        return 'Extractor Google Sheets & Supabase SQL';
      default:
        return 'Panel de Gestión';
    }
  };

  const currentTeam = authorizedTeams.find(t => t.id === selectedTeamId);
  const pendingAdvances = currentUser.role === 'gerente'
    ? wageAdvances.filter(advance => advance.status === 'pending')
    : [];

  return (
    <header className="h-16 bg-slate-900/90 backdrop-blur border-b border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-3 sm:gap-6 z-20 shrink-0">
      {/* Zone 1: Breadcrumbs & Context */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <button
          onClick={onToggleMobileSidebar}
          className="lg:hidden p-1.5 rounded-lg bg-slate-800 text-slate-300 hover:text-white"
          aria-label="Abrir menú de navegación"
        >
          <Layers className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-1.5 sm:gap-2 text-xs font-medium text-slate-400 min-w-0">
          <span className="hidden sm:inline">Nave Planes</span>
          <span className="hidden sm:inline text-slate-600">/</span>
          <span className="text-slate-200 font-semibold truncate">{getBreadcrumbTitle()}</span>
        </div>

        {/* Team filter dropdown (Visible for Gerente/Admin or displays locked team for supervisor) */}
        {activeTab === 'pacing' ? null : currentUser.role !== 'supervisor' ? (
          <div className="hidden lg:flex items-center ml-4 pl-4 border-l border-slate-800">
            <span className="text-xs text-slate-400 mr-2 flex items-center gap-1">
              <Layers className="w-3.5 h-3.5" /> Equipo:
            </span>
            <select
              aria-label="Filtrar por equipo"
              value={selectedTeamId}
              onChange={e => setSelectedTeamId(e.target.value)}
              className="bg-slate-800 border border-slate-700 text-xs text-slate-200 rounded px-2.5 py-1 focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="all">{currentUser.role === 'gerente' ? 'Mis equipos' : 'Todos los equipos'}</option>
              {authorizedTeams.map(t => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="hidden lg:flex items-center ml-4 pl-4 border-l border-slate-800 text-xs text-blue-400 font-medium">
            <Layers className="w-3.5 h-3.5 mr-1.5" />
            <span>{currentTeam?.name || 'Mi Equipo'}</span>
          </div>
        )}
      </div>

      {/* Zone 2: Actions & Pipeline Sync */}
      <div className="flex items-center gap-3">
        <a
          href="https://foxcrm.net/app/reporte_cartera_leads.php"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-orange-500/10 hover:bg-orange-500/20 text-xs font-semibold text-orange-300 border border-orange-500/30 transition-colors"
          title="Abrir el reporte de cartera de leads en Fox CRM"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Ir a Fox CRM</span>
        </a>

        {/* Configuration is intentionally restricted to the platform administrator. */}
        {['admin','direccion','gerente','supervisor','rrhh'].includes(currentUser.role) && (
          <button
            onClick={onOpenCalendarConfig}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-800/80 hover:bg-slate-700 text-xs font-medium text-slate-300 border border-slate-700/80 transition-colors"
            title="Abrir calendario operativo" aria-label="Abrir calendario operativo"
          >
            <Calendar className="w-3.5 h-3.5 text-blue-400" />
            <span className="hidden sm:inline">{selected
              ? formatOperationalDate(selected.start) + '–' + formatOperationalDate(selected.end)
              : loading ? 'Calendario' : error ? 'Calendario no disponible' : 'Sin período vigente'}</span>
            {selected && periodState(selected, today) === 'closed' &&
              <span className="text-amber-300">Histórico</span>}
            {selected && periodState(selected, today) === 'future' &&
              <span className="text-sky-300">Futuro</span>}
            <Settings className="w-3 h-3 text-slate-400 ml-1" />
          </button>
        )}

        {currentUser.role === 'gerente' && (
          <div className="relative">
            <button
              onClick={() => setShowNotifications(value => !value)}
              className="relative flex items-center justify-center w-9 h-9 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors"
              aria-label={`Notificaciones: ${pendingAdvances.length} adelantos pendientes`}
              aria-expanded={showNotifications}
              title="Adelantos pendientes de autorización"
            >
              <Bell className="w-4 h-4 text-amber-300" />
              {pendingAdvances.length > 0 && (
                <span className="absolute -top-1.5 -right-1.5 min-w-4 h-4 px-1 rounded-full bg-red-500 text-[10px] leading-4 text-white font-bold">
                  {pendingAdvances.length}
                </span>
              )}
            </button>

            {showNotifications && (
              <div className="absolute right-0 mt-2 w-80 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl z-50 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                  <span className="text-xs font-bold text-white">Pendientes de Gerencia</span>
                  <span className="text-[10px] text-amber-300 font-semibold">{pendingAdvances.length} adelantos</span>
                </div>
                {pendingAdvances.length === 0 ? (
                  <div className="px-4 py-5 text-xs text-slate-400">No hay adelantos pendientes de autorización.</div>
                ) : (
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-800">
                    {pendingAdvances.map(advance => {
                      const seller = sellers.find(item => item.id === advance.seller_id);
                      return (
                        <div key={advance.id} className="px-4 py-3">
                          <div className="text-xs font-semibold text-slate-100">Adelanto pendiente · {seller?.name || 'Vendedor'}</div>
                          <div className="mt-1 flex items-center gap-1 text-[11px] text-slate-400">
                            <Clock3 className="w-3 h-3" />
                            <span>Solicitado el {advance.request_date}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="px-4 py-2.5 bg-slate-950/60 text-[11px] text-slate-400">
                  Autorizá o rechazá cada pedido desde RRHH & Adelantos.
                </div>
              </div>
            )}
          </div>
        )}

        {/* Data-Extractor Sync Button */}
        {currentUser.isPlatformOwner === true && <button
          onClick={syncDataExtractor}
          disabled={isSyncingDataExtractor}
          className="flex items-center gap-2 px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700/80 text-xs font-medium text-slate-200 border border-slate-700 transition-colors"
          title={`Sincronizar leads de Fox CRM y planillas de calidad. Última: ${lastSyncTime}`}
        >
          <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${isSyncingDataExtractor ? 'animate-spin' : ''}`} />
          <span className="hidden md:inline">
            {isSyncingDataExtractor ? 'Sincronizando Fox CRM...' : 'Data-Extractor'}
          </span>
          <span className="hidden xl:inline text-[10px] text-slate-400 ml-1 border-l border-slate-700 pl-1.5">
            {lastSyncTime.split('(')[0]}
          </span>
        </button>}

        {/* Authenticated user menu */}
        <div className="relative">
          <button
            onClick={() => setShowAccountMenu(value => !value)}
            className="flex items-center gap-2.5 px-3 py-1.5 rounded bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-left transition-colors"
            aria-label="Abrir menú de cuenta"
            aria-expanded={showAccountMenu}
          >
            <div className="w-7 h-7 rounded-full bg-blue-600/30 border border-blue-500/40 flex items-center justify-center text-xs font-bold text-blue-300 shrink-0">
              {currentUser.name.charAt(0)}
            </div>
            <div className="hidden md:block leading-tight text-left">
              <div className="text-xs font-semibold text-slate-200">{currentUser.name}</div>
              <div className="text-[10px] text-blue-400 uppercase tracking-wider font-semibold">
                {currentUser.role === 'admin' && !currentUser.isPlatformOwner ? 'Acceso global histórico' : ACCOUNT_ROLE_LABELS[currentUser.role]}
              </div>
            </div>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 ml-1" />
          </button>
          {showAccountMenu && <div className="absolute right-0 mt-2 w-56 overflow-hidden rounded-lg border border-slate-700 bg-slate-900 shadow-2xl z-50"><button onClick={() => { setShowAccountMenu(false); setShowAccountSettings(true); }} className="w-full px-4 py-3 text-left text-xs font-medium text-slate-200 hover:bg-slate-800">Mi cuenta y contraseña</button><button onClick={() => void signOut()} className="flex w-full items-center gap-2 border-t border-slate-800 px-4 py-3 text-left text-xs font-medium text-red-300 hover:bg-slate-800"><LogOut className="h-3.5 w-3.5" />Cerrar sesión</button></div>}
        </div>
      </div>
      {showAccountSettings && <AccountSettingsModal onClose={() => setShowAccountSettings(false)} />}
    </header>
  );
};
