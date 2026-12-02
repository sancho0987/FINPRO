import { createContext, useCallback, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { useLocation } from 'react-router-dom';
import { api, ApiError, setUnauthorizedHandler } from '../api';
import { currentPeriod } from '../lib';
import type { Bootstrap, Category, FinancialScope, Member, Period, Settings, User } from '../types';

type AuthState = {
  loading: boolean; user: User | null; settings: Settings | null; categories: Category[]; members: Member[];
  householdRole: string | null; householdId: string | null; sharedHouseholds: boolean; hasTransactions: boolean; demoEnabled: boolean; period: Period | null;
  scope: FinancialScope; cutoffDay: number; currency: string; revision: number;
  refresh: () => Promise<void>; setPeriod: (period: Period) => void; resetPeriod: (scope: FinancialScope) => void;
};
const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: PropsWithChildren) {
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<Bootstrap | null>(null);
  const [periods, setPeriods] = useState<Partial<Record<FinancialScope, Period>>>({});
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(async () => {
    // No hay sesión al visitar login/registro: es un estado normal, no un error visible.
    const result = await api.get<Bootstrap>('/api/bootstrap', undefined, { silent401: true });
    if (!result?.settings || !result.user) throw new ApiError(502, 'BOOTSTRAP_INVALID', 'El servidor devolvió una sesión incompleta.');
    setData(result);
    setRevision((value) => value + 1);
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
    refresh()
      .catch((error: unknown) => {
        if (!(error instanceof ApiError) || error.status !== 401) console.error(error);
      })
      .finally(() => setLoading(false));
  }, [refresh, isPublicRoute]);
  useEffect(() => setUnauthorizedHandler(() => { setData(null); setLoading(false); }), []);
  const scope: FinancialScope = !data?.sharedHouseholds || location.pathname === '/familia'
    || (data.householdId && new URLSearchParams(location.search).get('visibility') === 'shared') ? 'shared' : 'personal';
  const cutoffDay = scope === 'personal' ? 1 : data?.settings.cutoffDay ?? 1;
  const period = data ? periods[scope] ?? currentPeriod(cutoffDay) : null;
  const setPeriod = useCallback((next: Period) => setPeriods((old) => ({ ...old, [scope]: next })), [scope]);
  const resetPeriod = useCallback((scope: FinancialScope) => setPeriods((old) => ({ ...old, [scope]: undefined })), []);
  const currency = scope === 'personal' ? 'COP' : data?.settings.currency ?? 'COP';
  const value = useMemo<AuthState>(() => ({
    loading, user: data?.user ?? null, settings: data?.settings ?? null, categories: data?.categories ?? [], members: data?.members ?? [],
    householdRole: data?.householdRole ?? null, householdId: data?.householdId ?? null, sharedHouseholds: data?.sharedHouseholds === true, hasTransactions: data?.hasTransactions ?? false, demoEnabled: data?.demoEnabled !== false, period, refresh, setPeriod, resetPeriod, scope, cutoffDay, currency, revision,
  }), [loading, data, period, refresh, setPeriod, resetPeriod, scope, cutoffDay, currency, revision]); 
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth debe utilizarse dentro de AuthProvider');
  return value;
};
