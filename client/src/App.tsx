import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { BrowserRouter } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { AuthPage } from './components/AuthPage';
import { AppShell } from './components/AppShell';
import { DashboardPage, Loading } from './pages/DashboardPage';
import { TransactionsPage } from './pages/TransactionsPage';
import { FamilyPage } from './pages/FamilyPage';
import { SettingsPage } from './pages/SettingsPage';
import { ProfilePage } from './pages/ProfilePage';
import { UsersPage } from './pages/UsersPage';

const ReportsPage = lazy(async () => ({ default: (await import('./pages/ReportsPage')).ReportsPage }));
const DebtsPage = lazy(async () => ({ default: (await import('./pages/DebtsPage')).DebtsPage }));

function Protected() {
  const { loading, user, bootstrapError, retryBootstrap } = useAuth();
  const location = useLocation();
  if (loading) return <main className="auth-main"><div className="auth-card">Cargando…</div></main>;
  if (bootstrapError) return <main className="auth-main"><div className="auth-card">
    <p className="form-error" role="alert">{bootstrapError}</p>
    <button className="btn btn-primary" type="button" onClick={retryBootstrap}>Reintentar</button>
  </div></main>;
  if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  return <AppShell />;
}

function AdminRoute() {
  const { user, sharedHouseholds, householdId } = useAuth();
  if (sharedHouseholds && !householdId) return <Navigate to="/familia" replace />;
  return user?.role === 'admin' ? <UsersPage /> : <Navigate to="/dashboard" replace />;
}

function LegacyEntry() {
  const { hash } = useLocation();
  const target = hash.match(/^#\/?(dashboard|gastos|deudas|familia|reportes|config|perfil|usuarios)(\?.*)?$/);
  return <Navigate to={target ? `/${target[1]}${target[2] ?? ''}` : '/dashboard'} replace />;
}

export function App() {
  return <BrowserRouter>
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/register" element={<AuthPage mode="register" />} />
        <Route path="/forgot" element={<AuthPage mode="forgot" />} />
        <Route path="/reset" element={<AuthPage mode="reset" />} />
        <Route element={<Protected />}>
          <Route path="/" element={<LegacyEntry />} />
          <Route path="/app" element={<LegacyEntry />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/gastos" element={<TransactionsPage />} />
          <Route path="/deudas" element={<Suspense fallback={<Loading />}><DebtsPage /></Suspense>} />
          <Route path="/familia" element={<FamilyPage />} />
          <Route path="/reportes" element={<Suspense fallback={<Loading />}><ReportsPage /></Suspense>} />
          <Route path="/config" element={<SettingsPage />} />
          <Route path="/perfil" element={<ProfilePage />} />
          <Route path="/usuarios" element={<AdminRoute />} />
        </Route>
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </AuthProvider>
  </BrowserRouter>; 
}
