import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { previousPeriod, periodLabel } from '../lib';
import { api } from '../api';
import { TransactionModal } from './TransactionModal';

const navigationItems = [
  ['/dashboard', 'home', 'Resumen'],
  ['/gastos', 'receipt', 'Movimientos'],
  ['/familia', 'users', 'Familia'],
  ['/reportes', 'chart', 'Reportes'],
] as const;

type NavIconName = (typeof navigationItems)[number][1];
type Theme = 'light' | 'dark';

export function AppShell() {
  const { user, settings, period, setPeriod, categories, members, refresh } = useAuth();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;

    const closeOutside = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };

    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('keydown', closeEscape);
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('keydown', closeEscape);
    };
  }, [menuOpen]);

  if (!user || !settings || !period) return null;

  const logout = async () => {
    try {
      await api.post('/api/auth/logout', {}, { silent401: true });
    } finally {
      navigate('/login', { replace: true });
      window.location.reload();
    }
  };

  const changeTheme = () => setTheme(toggleTheme());
  const nextThemeLabel = theme === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro';

  return (
    <div className="shell react-shell">
      <aside className="sidebar">
        <Link className="brand-lockup" to="/dashboard">
          <LogoMark />
          <span>
            FIN<b>PRO</b>
          </span>
        </Link>

        <nav className="nav" aria-label="Navegación principal">
          {navigationItems.map(([to, icon, label]) => (
            <NavLink key={to} to={to}>
              <NavIcon name={icon} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="user-menu-wrap" ref={menuRef}>
          <button className="user-chip" type="button" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
            <span className="avatar">{user.name.slice(0, 1).toUpperCase()}</span>
            <span className="meta">
              <b>{user.name}</b>
              <span>{user.role === 'admin' ? 'Administrador' : 'Usuario'}</span>
            </span>
          </button>

          {menuOpen && (
            <div className="popover sidebar-popover" role="menu">
              <div className="who">
                <b>{user.name}</b>
                <span>{user.email}</span>
              </div>
              <NavLink to="/config" role="menuitem" onClick={() => setMenuOpen(false)}>
                ⚙ Configuración
              </NavLink>
              <NavLink to="/perfil" role="menuitem" onClick={() => setMenuOpen(false)}>
                ◉ Mi perfil
              </NavLink>
              {user.role === 'admin' && (
                <NavLink to="/usuarios" role="menuitem" onClick={() => setMenuOpen(false)}>
                  ▣ Usuarios
                </NavLink>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  changeTheme();
                  setMenuOpen(false);
                }}
              >
                <ThemeIcon theme={theme} />
                {nextThemeLabel}
              </button>
              <button type="button" className="danger" role="menuitem" onClick={logout}>
                ↪ Cerrar sesión
              </button>
            </div>
          )}
        </div>
      </aside>

      <div className="content">
        <header className="topbar">
          <Link className="brand-lockup" to="/dashboard">
            <LogoMark />
            <span>
              FIN<b>PRO</b>
            </span>
          </Link>
          <div className="period">
            <button type="button" onClick={() => setPeriod(previousPeriod(period, -1))} aria-label="Período anterior">
              ‹
            </button>
            <output>{periodLabel(period, settings.cutoffDay)}</output>
            <button type="button" onClick={() => setPeriod(previousPeriod(period, 1))} aria-label="Período siguiente">
              ›
            </button>
          </div>
          <span className="spacer" />
          <button type="button" className="btn btn-primary hide-mobile" onClick={() => setAdding(true)}>
            ＋ Nuevo movimiento
          </button>
          <NavLink className="btn btn-ghost hide-mobile" to="/config">
            Configuración
          </NavLink>
          <button className="btn btn-icon" type="button" aria-label={nextThemeLabel} title={nextThemeLabel} onClick={changeTheme}>
            <ThemeIcon theme={theme} />
          </button>
        </header>
        <main id="view">
          <Outlet />
        </main>
      </div>

      <nav className="tabbar" aria-label="Navegación móvil">
        {navigationItems.slice(0, 2).map(([to, icon, label]) => (
          <NavLink key={to} to={to}>
            <NavIcon name={icon} />
            <span>{label}</span>
          </NavLink>
        ))}
        <button className="fab" type="button" aria-label="Nuevo movimiento" onClick={() => setAdding(true)}>
          ＋
        </button>
        {navigationItems.slice(2).map(([to, icon, label]) => (
          <NavLink key={to} to={to}>
            <NavIcon name={icon} />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>

      {adding && <TransactionModal categories={categories} members={members} onClose={() => setAdding(false)} onSaved={refresh} />}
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

function NavIcon({ name }: { name: NavIconName }) {
  return (
    <svg className="icon nav-glyph" viewBox="0 0 24 24" aria-hidden="true">
      {name === 'home' && (
        <>
          <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V10Z" />
          <path d="M9 21v-7h6v7" />
        </>
      )}
      {name === 'receipt' && (
        <>
          <rect x="5" y="3" width="14" height="18" rx="2" />
          <path d="M8 8h8M8 12h8M8 16h5" />
        </>
      )}
      {name === 'users' && (
        <>
          <circle cx="9" cy="8" r="3" />
          <path d="M3 21v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M21 21v-2a6 6 0 0 0-3-5.2" />
        </>
      )}
      {name === 'chart' && (
        <>
          <path d="M4 19V5M4 19h17" />
          <path d="m8 15 4-5 3 3 5-7" />
        </>
      )}
    </svg>
  );
}

function ThemeIcon({ theme }: { theme: Theme }) {
  return theme === 'dark' ? (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  ) : (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M21 15.2A9 9 0 1 1 8.8 3 7 7 0 0 0 21 15.2Z" />
    </svg>
  );
}

function toggleTheme(): Theme {
  const root = document.documentElement;
  const theme: Theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.theme = theme;
  try {
    localStorage.setItem('finpro_theme', theme);
  } catch {
    // Theme persistence is optional.
  }
  return theme;
}
