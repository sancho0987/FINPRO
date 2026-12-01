import { createContext, useCallback, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { useLocation } from 'react-router-dom';
import { api, ApiError, setUnauthorizedHandler } from '../api';
import { currentPeriod } from '../lib';
import type { Bootstrap, Category, Member, Period, Settings, User } from '../types';

type AuthState = {
  loading: boolean; user: User | null; settings: Settings | null; categories: Category[]; members: Member[];
  householdRole: string | null; householdId: string | null; sharedHouseholds: boolean; hasTransactions: boolean; demoEnabled: boolean; period: Period | null;
  refresh: () => Promise<void>; setPeriod: (period: Period) => void;
};
const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: PropsWithChildren) {
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<Bootstrap | null>(null);
  const [period, setPeriod] = useState<Period | null>(null);
  const refresh = useCallback(async () => {
    // No hay sesión al visitar login/registro: es un estado normal, no un error visible.
    const result = await api.get<Bootstrap>('/api/bootstrap', undefined, { silent401: true });
    if (!result?.settings || !result.user) throw new ApiError(502, 'BOOTSTRAP_INVALID', 'El servidor devolvió una sesión incompleta.');
    setData(result);
    setPeriod((old) => old ?? currentPeriod(result.settings.cutoffDay));
  }, []);
  const isPublicRoute = ['/login', '/register', '/forgot', '/reset'].includes(location.pathname);
  useEffect(() => {
    // Login, registro y recuperación no necesitan bootstrap; pedirlo sin sesión
    // solo produciría un 401 esperado que el navegador muestra como error.
    if (isPublicRoute) {
      setLoading(false);
      return;
    }
    setLoading(true);
    refresh().catch((error: unknown) => { if (!(error instanceof ApiError) || error.status !== 401) console.error(error); }).finally(() => setLoading(false));
  }, [refresh, isPublicRoute]);
  useEffect(() => setUnauthorizedHandler(() => { setData(null); setLoading(false); }), []);
  const value = useMemo<AuthState>(() => ({
    loading, user: data?.user ?? null, settings: data?.settings ?? null, categories: data?.categories ?? [], members: data?.members ?? [],
    householdRole: data?.householdRole ?? null, householdId: data?.householdId ?? null, sharedHouseholds: data?.sharedHouseholds === true, hasTransactions: data?.hasTransactions ?? false, demoEnabled: data?.demoEnabled !== false, period, refresh, setPeriod,
  }), [loading, data, period, refresh]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth debe utilizarse dentro de AuthProvider');
  return value;
};
