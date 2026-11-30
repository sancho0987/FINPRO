import { FormEvent, useEffect, useState } from 'react';
import type * as React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useAuth } from '../contexts/AuthContext';

type Mode = 'login' | 'register' | 'forgot' | 'reset';
export function AuthPage({ mode }: { mode: Mode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (user) navigate('/dashboard', { replace: true });
  }, [user, navigate]);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      if (mode === 'login') {
        await api.post('/api/auth/login', { email: values.email, password: values.password });
        try {
          await api.get('/api/bootstrap', undefined, { silent401: true });
        } catch (cause) {
          if (cause instanceof ApiError && cause.status === 401) {
            throw new Error(
              'Tus credenciales son válidas, pero tu cuenta no tiene acceso a un hogar configurado. Revisa la membresía del hogar y las migraciones de Supabase.'
            );
          }
          throw cause;
        }
        window.location.assign((location.state as { from?: string } | null)?.from ?? '/dashboard');
        return;
      }
      if (mode === 'register') {
        if (values.password !== values.confirm) throw new Error('Las contraseñas no coinciden.');
        const result = await api.post<{ message?: string }>('/api/auth/register', { name: values.name, email: values.email, password: values.password });
        if (result.message) {
          setDone(result.message);
          return;
        }
        window.location.assign('/dashboard');
        return;
      }
      if (mode === 'forgot') {
        await api.post('/api/auth/forgot-password', { email: values.email });
        setDone('Si el correo existe, recibirás un enlace para restablecer tu contraseña.');
      }
      if (mode === 'reset') {
        const token = new URLSearchParams(location.search).get('token');
        await api.post('/api/auth/reset-password', { token, password: values.password });
        setDone('Tu contraseña fue actualizada. Ya puedes iniciar sesión.');
      }
    } catch (cause) {
      setError(cause instanceof ApiError || cause instanceof Error ? cause.message : 'No pudimos completar la solicitud.');
    } finally {
      setBusy(false);
    }
  };
  const title = { login: 'Bienvenido de nuevo', register: 'Crea tu cuenta', forgot: 'Recupera tu contraseña', reset: 'Crea una nueva contraseña' }[mode];
  return (
    <div className="auth">
      <aside className="auth-brand">
        <Link className="brand-lockup" to="/login">
          <LogoMark />
          <span>
            FIN<b>PRO</b>
          </span>
        </Link>
        <div className="auth-pitch">
          <h1>Cada peso del hogar, a la vista.</h1>
          <ul>
            <li>
              <span className="check">✓</span>
              <span>
                <b>Presupuesto por categoría</b> con avisos antes de pasarte.
              </span>
            </li>
            <li>
              <span className="check">✓</span>
              <span>
                <b>Gastos hormiga</b> detectados automáticamente.
              </span>
            </li>
            <li>
              <span className="check">✓</span>
              <span>
                <b>Cada miembro de la familia</b> con su propio detalle.
              </span>
            </li>
          </ul>
          <div className="auth-bars" aria-hidden="true">
            <i style={{ '--w': '82%', '--c': 'var(--brand)', '--d': '.1s' } as React.CSSProperties} />
            <i style={{ '--w': '56%', '--c': 'var(--info)', '--d': '.25s' } as React.CSSProperties} />
            <i style={{ '--w': '34%', '--c': 'var(--warn)', '--d': '.4s' } as React.CSSProperties} />
            <i style={{ '--w': '68%', '--c': '#a78bfa', '--d': '.55s' } as React.CSSProperties} />
          </div>
        </div>
        <p className="auth-foot">Tus datos son privados: cada cuenta solo ve su propia información.</p>
      </aside>
      <main className="auth-main">
        <button className="btn btn-icon theme-fab" type="button" onClick={toggleTheme} aria-label="Cambiar tema">
          ◐
        </button>
        <div className="auth-card">
          <Link className="brand-lockup mobile-brand" to="/login">
            <LogoMark />
            <span>
              FIN<b>PRO</b>
            </span>
          </Link>
          <h2>{title}</h2>
          <p className="lead">
            {mode === 'login'
              ? 'Ingresa para ver el estado de tus finanzas.'
              : mode === 'register'
                ? 'Empieza a controlar los gastos de tu hogar en minutos.'
                : 'Completa el formulario para continuar.'}
          </p>
          {done ? (
            <div className="success-box">
              <p>{done}</p>
              {mode === 'reset' && (
                <Link className="btn btn-primary btn-block" to="/login">
                  Ir a iniciar sesión
                </Link>
              )}
            </div>
          ) : (
            <form onSubmit={submit} noValidate>
              {error && (
                <div className="form-error" role="alert">
                  {error}
                </div>
              )}
              {mode === 'register' && <Field name="name" label="Nombre" autoComplete="name" />}
              {mode !== 'reset' && <Field name="email" label="Correo electrónico" type="email" autoComplete="email" />}
              {mode !== 'forgot' && (
                <Field
                  name="password"
                  label={mode === 'reset' ? 'Nueva contraseña' : 'Contraseña'}
                  type="password"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                />
              )}
              {(mode === 'register' || mode === 'reset') && <Field name="confirm" label="Confirmar contraseña" type="password" autoComplete="new-password" />}
              <button className="btn btn-primary btn-block" disabled={busy}>
                {busy
                  ? 'Procesando…'
                  : mode === 'login'
                    ? 'Iniciar sesión'
                    : mode === 'register'
                      ? 'Crear cuenta'
                      : mode === 'forgot'
                        ? 'Enviar enlace'
                        : 'Guardar contraseña'}
              </button>
            </form>
          )}
          <div className="auth-links">
            {mode === 'login' && (
              <>
                <Link to="/forgot">¿Olvidaste tu contraseña?</Link>
                <span>
                  ¿Aún no tienes cuenta? <Link to="/register">Crear cuenta</Link>
                </span>
              </>
            )}
            {mode !== 'login' && <Link to="/login">Volver a iniciar sesión</Link>}
          </div>
        </div>
      </main>
    </div>
  );
}
function Field({ name, label, type = 'text', autoComplete }: { name: string; label: string; type?: string; autoComplete?: string }) {
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input className="input" id={name} name={name} type={type} autoComplete={autoComplete} required />
    </div>
  );
}
function LogoMark() {
  return (
    <span className="logo-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <rect x="4" y="11" width="4" height="9" rx="1.5" />
        <rect x="10" y="4" width="4" height="16" rx="1.5" />
        <rect x="16" y="8" width="4" height="12" rx="1.5" />
      </svg>
    </span>
  );
}
function toggleTheme() {
  const root = document.documentElement;
  const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.theme = theme;
  try {
    localStorage.setItem('finpro_theme', theme);
  } catch {
    /* optional */
  }
}
