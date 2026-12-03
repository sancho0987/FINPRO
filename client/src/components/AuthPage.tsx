import { FormEvent, useEffect, useState } from 'react';
import type * as React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useAuth } from '../contexts/AuthContext';

type Mode = 'login' | 'register' | 'forgot' | 'reset';
type PublicConfig = { googleLoginEnabled?: boolean };

function requestedDestination(location: ReturnType<typeof useLocation>) {
  const requested = (location.state as { from?: string } | null)?.from;
  return typeof requested === 'string' && requested.startsWith('/') && !requested.startsWith('//') ? requested : '/dashboard';
}

export function AuthPage({ mode }: { mode: Mode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [emailForVerification, setEmailForVerification] = useState('');
  const [needsVerification, setNeedsVerification] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const supportsGoogle = mode === 'login' || mode === 'register';
  useEffect(() => {
    if (user && mode !== 'reset') navigate(requestedDestination(location), { replace: true });
  }, [user, navigate, location, mode]);
  useEffect(() => {
    let cancelled = false;
    if (!supportsGoogle) {
      setGoogleEnabled(false);
      return () => {
        cancelled = true;
      };
    }
    api
      .get<PublicConfig>('/api/public-config', undefined, { silent401: true })
      .then((config) => {
        if (!cancelled) setGoogleEnabled(config.googleLoginEnabled === true);
      })
      .catch(() => {
        if (!cancelled) setGoogleEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, [supportsGoogle]);

  const beginGoogle = () => {
    const next = requestedDestination(location);
    window.location.assign(`/api/auth/oauth/google?next=${encodeURIComponent(next)}`);
  };

  const resendConfirmation = async () => {
    if (!emailForVerification) return;
    setError('');
    setResending(true);
    try {
      const result = await api.post<{ message: string }>('/api/auth/resend-confirmation', { email: emailForVerification });
      setDone(result.message);
      setNeedsVerification(false);
    } catch (cause) {
      setError(cause instanceof ApiError || cause instanceof Error ? cause.message : 'No pudimos reenviar el enlace.');
    } finally {
      setResending(false);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setProgress('');
    setNeedsVerification(false);
    setBusy(true);
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      if (mode === 'login') {
        await api.post('/api/auth/login', { email: values.email, password: values.password });
        setProgress('Estamos preparando los datos de tu hogar…');
        await api.get('/api/bootstrap', undefined, { silent401: true });
        window.location.assign(requestedDestination(location));
        return;
      }
      if (mode === 'register') {
        if (values.password !== values.confirm) throw new Error('Las contraseñas no coinciden.');
        const result = await api.post<{ message?: string }>('/api/auth/register', { name: values.name, email: values.email, password: values.password });
        setEmailForVerification(String(values.email));
        if (result.message) {
          setDone(result.message);
          return;
        }
        setProgress('Tu cuenta fue creada. Estamos preparando tu hogar…');
        await api.get('/api/bootstrap', undefined, { silent401: true });
        window.location.assign(requestedDestination(location));
        return;
      }
      if (mode === 'forgot') {
        await api.post('/api/auth/forgot-password', { email: values.email });
        setDone('Si el correo existe, recibirás un enlace para restablecer tu contraseña.');
      }
      if (mode === 'reset') {
        if (values.password !== values.confirm) throw new Error('Las contraseñas no coinciden.');
        const query = new URLSearchParams(location.search);
        if (query.get('recovery') === '1') {
          await api.post('/api/auth/recovery/password', { password: values.password });
        } else {
          await api.post('/api/auth/reset-password', { token: query.get('token'), password: values.password });
        }
        window.location.assign('/login?password=updated');
        return;
      }
    } catch (cause) {
      if (mode === 'login' && cause instanceof ApiError && /confirma tu correo/i.test(cause.message)) {
        setEmailForVerification(String(values.email));
        setNeedsVerification(true);
      }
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
              {mode === 'register' && emailForVerification && (
                <button className="btn btn-ghost auth-action" type="button" disabled={resending} onClick={resendConfirmation}>
                  {resending ? 'Reenviando…' : 'Reenviar enlace de confirmación'}
                </button>
              )}
              {mode === 'reset' && (
                <Link className="btn btn-primary btn-block" to="/login">
                  Ir a iniciar sesión
                </Link>
              )}
            </div>
          ) : (
            <form onSubmit={submit} noValidate>
              {mode === 'login' && new URLSearchParams(location.search).get('password') === 'updated' && <p className="form-ok" role="status">Tu contraseña fue actualizada. Ya puedes iniciar sesión.</p>}
              {error && (
                <div className="form-error" role="alert">
                  <p>{error}</p>
                  {needsVerification && emailForVerification && (
                    <button className="btn btn-ghost auth-error-action" type="button" disabled={resending} onClick={resendConfirmation}>
                      {resending ? 'Reenviando…' : 'Reenviar enlace de confirmación'}
                    </button>
                  )}
                </div>
              )}
              {progress && (
                <div className="success-box" role="status">
                  <p>{progress}</p>
                </div>
              )}
              {supportsGoogle && googleEnabled && (
                <>
                  <button className="btn btn-block oauth-login" type="button" disabled={busy} onClick={beginGoogle}>
                    <GoogleIcon />
                    Continuar con Google
                  </button>
                  <div className="oauth-separator">o con correo</div>
                </>
              )}
              {mode === 'register' && <Field name="name" label="Nombre" autoComplete="name" />}
              {mode !== 'reset' && <Field name="email" label="Correo electrónico" type="email" autoComplete="email" />}
              {mode !== 'forgot' && (
                <>
                  <Field
                    name="password"
                    label={mode === 'reset' ? 'Nueva contraseña' : 'Contraseña'}
                    type="password"
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    minLength={mode === 'login' ? undefined : 8}
                  />
                  {(mode === 'register' || mode === 'reset') && <p className="password-note">Usa al menos 8 caracteres, con una letra y un número.</p>}
                </>
              )}
              {(mode === 'register' || mode === 'reset') && (
                <Field name="confirm" label="Confirmar contraseña" type="password" autoComplete="new-password" minLength={8} />
              )}
              <button className="btn btn-primary btn-block" disabled={busy}>
                {busy
                  ? progress || 'Procesando…'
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
function Field({
  name,
  label,
  type = 'text',
  autoComplete,
  minLength,
}: {
  name: string;
  label: string;
  type?: string;
  autoComplete?: string;
  minLength?: number;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <div className={type === 'password' ? 'auth-password' : undefined}>
        <input className="input" id={name} name={name} type={type === 'password' && visible ? 'text' : type} autoComplete={autoComplete} minLength={minLength} required />
        {type === 'password' && <button type="button" className="auth-password-toggle" aria-label={`${visible ? 'Ocultar' : 'Mostrar'} ${label.toLocaleLowerCase('es')}`} aria-pressed={visible} onClick={() => setVisible(!visible)}>{visible ? 'Ocultar' : 'Mostrar'}</button>}
      </div>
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
function GoogleIcon() {
  return (
    <svg className="oauth-google-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M21.8 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.5a4.7 4.7 0 0 1-2 3.1v2.5h3.2c1.9-1.8 3.1-4.3 3.1-7.4Z" />
      <path fill="#34A853" d="M12 22c2.7 0 5-.9 6.7-2.4l-3.2-2.5c-.9.6-2 .9-3.5.9-2.7 0-5-1.8-5.8-4.3H2.9v2.6A10 10 0 0 0 12 22Z" />
      <path fill="#FBBC05" d="M6.2 13.7a6 6 0 0 1 0-3.4V7.7H2.9a10 10 0 0 0 0 8.6l3.3-2.6Z" />
      <path fill="#EA4335" d="M12 6a5.4 5.4 0 0 1 3.8 1.5l2.8-2.8A9.9 9.9 0 0 0 2.9 7.7l3.3 2.6C7 7.8 9.3 6 12 6Z" />
    </svg>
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
