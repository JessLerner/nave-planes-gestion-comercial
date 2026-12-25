import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { User } from '../types';
import { getSupabaseClient } from './supabase';
import { closePresenceSession, sendPresencePulse, startPresence } from '../services/activity/presence';

type AuthState = {
  session: Session | null;
  user: User | null;
  loading: boolean;
  configurationError: string | null;
  mustSetPassword: boolean;
  signIn: (email: string, password: string) => Promise<{ error?: string }>;
  signOut: () => Promise<void>;
  resetPassword: (email: string) => Promise<{ error?: string }>;
  updatePassword: (password: string) => Promise<{ error?: string }>;
};

const AuthContext = createContext<AuthState | null>(null);
function getRecoveryRedirectUrl() {
  return `${window.location.origin}/restablecer-contrasena`;
}

function isPasswordSetupLink() {
  const fragment = window.location.hash;
  const query = new URLSearchParams(window.location.search);
  return fragment.includes('type=invite')
    || fragment.includes('type=recovery')
    || query.get('password-reset') === '1'
    || window.location.pathname === '/restablecer-contrasena';
}

function toUser(profile: Record<string, unknown>, email: string): User {
  return {
    id: String(profile.id),
    name: String(profile.full_name || 'Usuario Nave.Plan'),
    email,
    role: profile.role as User['role'],
    isPlatformOwner: profile.is_platform_owner === true && profile.role === 'admin',
    team_id: profile.team_id ? String(profile.team_id) : undefined,
    staff_member_id: profile.staff_member_id ? String(profile.staff_member_id) : undefined,
    branch: String(profile.branch || 'Nave.Plan'),
    capabilities: Array.isArray(profile.capabilities) ? profile.capabilities.map(String) : [],
  };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [configurationError, setConfigurationError] = useState<string | null>(null);
  const [mustSetPassword, setMustSetPassword] = useState(isPasswordSetupLink);

  const profileRead = React.useRef(0);
  useEffect(() => {
    if (!session || !user || user.id !== session.user.id) return;
    const accessToken = session.access_token;
    return startPresence((active, signal) => sendPresencePulse(accessToken, active, signal));
  }, [session, user]);

  useEffect(() => {
    if (!session) return;
    // Invalidate other open tabs without sending identities, tokens or roster fields.
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('naveplan:roster') : null;
    const remote = new Event('naveplan:roster-updated');
    if (channel) channel.onmessage = () => {
      window.dispatchEvent(remote);
      window.dispatchEvent(new Event('naveplan:directory-invalidated'));
    };
    const refresh = (event:Event) => {
      if (event !== remote) channel?.postMessage('refresh');
      void hydrateProfile(session);
    };
    window.addEventListener('naveplan:roster-updated', refresh);
    return () => { channel?.close(); window.removeEventListener('naveplan:roster-updated', refresh); };
  }, [session]);

  const hydrateProfile = async (activeSession: Session | null) => {
    const revision = ++profileRead.current;
    if (!activeSession) {
      setUser(null);
      setLoading(false);
      return;
    }

    try {
      const response = await fetch('/api/session', {
        headers: { Authorization: `Bearer ${activeSession.access_token}` },
      });
      const payload = await response.json();
      if (revision !== profileRead.current) return;
      if (!response.ok || !payload.success || !payload.profile) {
        setUser(null);
        setConfigurationError(payload.message || 'Tu cuenta todavía no tiene un perfil operativo asignado.');
        return;
      }
      setConfigurationError(null);
      setUser(toUser(payload.profile, activeSession.user.email || ''));
    } catch {
      if (revision !== profileRead.current) return;
      setUser(null);
      setConfigurationError('No se pudo validar el perfil de acceso. Intentá nuevamente.');
    } finally {
      if (revision === profileRead.current) setLoading(false);
    }
  };

  useEffect(() => {
    let subscription: { unsubscribe: () => void } | null = null;
    void getSupabaseClient().then(supabase => {
      if (!supabase) {
      setConfigurationError('Falta configurar la conexión pública de Supabase.');
      setLoading(false);
      return;
      }

      supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
        if (data.session && isPasswordSetupLink()) setMustSetPassword(true);
      void hydrateProfile(data.session);
      });

      const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      setSession(nextSession);
      if (event === 'PASSWORD_RECOVERY') setMustSetPassword(true);
      // A background TOKEN_REFRESHED event commonly fires when the browser
      // regains focus. Keeping `loading` true here unmounted the entire
      // operational workspace, which discarded forms and selected files.
      // Initial authentication is already blocking; subsequent refreshes
      // must update the profile without replacing the mounted application.
      if (!nextSession) {
        profileRead.current++;
        setUser(null);
        setLoading(false);
        return;
      }
      void hydrateProfile(nextSession);
      });
      subscription = listener.subscription;
    });
    return () => subscription?.unsubscribe();
  }, []);

  const value = useMemo<AuthState>(() => ({
    session,
    user,
    loading,
    configurationError,
    mustSetPassword,
    signIn: async (email, password) => {
      const supabase = await getSupabaseClient();
      if (!supabase) return { error: 'La conexión de acceso no está configurada.' };
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      return error ? { error: error.message } : {};
    },
    signOut: async () => {
      if (session) await closePresenceSession(session.access_token).catch(() => undefined);
      await (await getSupabaseClient())?.auth.signOut();
    },
    resetPassword: async email => {
      const supabase = await getSupabaseClient();
      if (!supabase) return { error: 'La conexión de acceso no está configurada.' };
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        // The explicit marker survives both hash and PKCE recovery redirects.
        redirectTo: getRecoveryRedirectUrl(),
      });
      return error ? { error: error.message } : {};
    },
    updatePassword: async password => {
      const supabase = await getSupabaseClient();
      if (!supabase) return { error: 'La conexión de acceso no está configurada.' };
      const { error } = await supabase.auth.updateUser({ password });
      if (!error) {
        setMustSetPassword(false);
        window.history.replaceState({}, document.title, window.location.pathname);
      }
      return error ? { error: error.message } : {};
    },
  }), [session, user, loading, configurationError, mustSetPassword]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth debe utilizarse dentro de AuthProvider.');
  return context;
}
