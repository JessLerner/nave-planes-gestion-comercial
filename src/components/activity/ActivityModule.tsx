import { useCallback } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { ActivityPanel } from './ActivityPanel';
import type { ActivityPage, ActivityQuery } from '../../types/activity-view';

type Props = { role:string; identityKey:string };

export function ActivityModule({role,identityKey}:Props) {
  const {session}=useAuth();
  const load=useCallback(async(query:ActivityQuery,signal:AbortSignal):Promise<ActivityPage>=>{
    if (!session) throw new Error('La sesión no está disponible.');
    const params=new URLSearchParams();
    for (const [key,value] of Object.entries(query)) {
      if (value!==undefined) params.set(key,String(value));
    }
    const response=await fetch('/api/activity?'+params.toString(),{
      headers:{Authorization:'Bearer '+session.access_token},
      cache:'no-store',
      signal,
    });
    if (!response.ok) throw new Error('No se pudo consultar la actividad.');
    const payload=await response.json() as {success?:boolean;data?:ActivityPage};
    if (!payload.success||!payload.data) throw new Error('La respuesta de actividad no es válida.');
    return payload.data;
  },[session]);
  if (!session) return null;
  return <ActivityPanel role={role} identityKey={identityKey} load={load}/>;
}
