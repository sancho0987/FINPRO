import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../contexts/AuthContext';
import { previousPeriod, periodLabel } from '../lib';
import { api } from '../api';
import { TransactionModal } from './TransactionModal';
import { Avatar } from './Avatar';
import { Icon } from './Icon';

const navigation = [
  ['/dashboard', 'home', 'Resumen'],
  ['/gastos', 'receipt', 'Movimientos'],
  ['/deudas', 'wallet', 'Deudas'],
  ['/familia', 'users', 'Familia'],
  ['/reportes', 'chart', 'Reportes'],
] as const;

type Theme = 'light' | 'dark';

export function AppShell() {
  const { user, period, setPeriod, cutoffDay, sharedHouseholds, householdId, refresh } = useAuth();
  const { pathname } = useLocation();
  const [adding, setAdding] = useState(false);
  const [menuTrigger, setMenuTrigger] = useState<HTMLButtonElement | null>(null);
  const [theme, setTheme] = useState<Theme>(() => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const menuRef = useRef<HTMLDivElement>(null);
  const themeIcon = theme === 'dark' ? 'sun' : 'moon';
  const themeLabel = theme === 'dark' ? 'Tema claro' : 'Tema oscuro';
  const periodVisible = pathname !== '/deudas' && navigation.some(([to]) => to === pathname)
    && (pathname !== '/familia' || (sharedHouseholds && !!householdId));

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menuTrigger || !menu) return;

    const viewport = window.visualViewport;
    const place = () => {
      const bounds = menuTrigger.getBoundingClientRect();
      const left = bounds.right > window.innerWidth - 40 ? window.innerWidth - menu.offsetWidth - 12
        : Math.min(Math.max(8, bounds.left), window.innerWidth - menu.offsetWidth - 8);
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportHeight = viewport?.height ?? window.innerHeight;
      const bottom = viewportTop + viewportHeight - 8;
      menu.style.maxHeight = `${Math.max(0, viewportHeight - 16)}px`;
      const top = bounds.bottom + 8 + menu.offsetHeight <= bottom ? bounds.bottom + 8 : bounds.top - menu.offsetHeight - 8;
      menu.style.left = `${Math.max(8, left)}px`;
      menu.style.top = `${Math.max(viewportTop + 8, Math.min(top, bottom - menu.offsetHeight))}px`;
    };
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.contains(event.target) && !menuTrigger.contains(event.target)) setMenuTrigger(null);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMenuTrigger(null);
      menuTrigger.focus();
    };
    place();
    menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeEscape);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeEscape);
    };
  }, [menuTrigger]);

  if (!user || !period) return null;

  const logout = async () => {
    setMenuTrigger(null);
    try {
      await api.post('/api/auth/logout', {}, { silent401: true });
    } finally {
      window.location.assign('/login');
    }
  };
  const changeTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    setTheme(next);
    try { localStorage.setItem('finpro_theme', next); } catch { /* El tema sigue activo en esta página. */ }
  };
  const closeMenu = () => setMenuTrigger(null);
  const navLink = ([to, icon, label]: typeof navigation[number]) => <NavLink key={to} to={to} aria-label={label}>
    <Icon name={icon} /><span>{label}</span>
  </NavLink>;

  return <>
    <div className="shell react-shell">
      <aside className="sidebar">
        <Link className="brand-lockup" to="/dashboard" aria-label="FINPRO, ir al resumen"><LogoMark /><span>FIN<b>PRO</b></span></Link>
        <nav className="nav" aria-label="Navegación principal">{navigation.map(navLink)}</nav>
        <button className="user-chip" type="button" aria-haspopup="menu" aria-label="Menú de usuario"
          aria-expanded={menuTrigger?.classList.contains('user-chip') ?? false}
          onClick={(event) => setMenuTrigger(menuTrigger === event.currentTarget ? null : event.currentTarget)}>
          <Avatar value={user.avatar} name={user.name} size={34} />
          <span className="meta"><b>{user.name}</b></span>
        </button>
      </aside>

      <div className="content">
        <header className="topbar">
          <Link className="brand-lockup" to="/dashboard" aria-label="FINPRO"><LogoMark /><span>FIN<b>PRO</b></span></Link>
          <div className="period" role="group" aria-label="Período" hidden={!periodVisible}>
            <button type="button" aria-label="Período anterior" onClick={() => setPeriod(previousPeriod(period, -1))}><Icon name="left" /></button>
            <output aria-live="polite">{periodLabel(period, cutoffDay)}</output>
            <button type="button" aria-label="Período siguiente" onClick={() => setPeriod(previousPeriod(period, 1))}><Icon name="right" /></button>
          </div>
          <span className="spacer" />
          <div className="top-actions">
            <button type="button" className="btn btn-primary hide-mobile" onClick={() => setAdding(true)}><Icon name="plus" />Nuevo movimiento</button>
            <button type="button" className="btn btn-icon" aria-label="Cambiar tema" title={themeLabel} onClick={changeTheme}><Icon name={themeIcon} /></button>
            <button type="button" className="btn btn-icon avatar-btn" aria-label="Menú de usuario" aria-haspopup="menu"
              aria-expanded={menuTrigger?.classList.contains('avatar-btn') ?? false}
              onClick={(event) => setMenuTrigger(menuTrigger === event.currentTarget ? null : event.currentTarget)}>
              <Avatar name={user.name} value={user.avatar} size={36} showDefault />
            </button>
          </div>
        </header>
        <main id="view">
          <Outlet />
        </main>
      </div>
    </div>

    <nav className="tabbar" aria-label="Navegación móvil">
      {navigation.slice(0, 2).map(navLink)}
      <button className="fab" type="button" aria-label="Nuevo movimiento" onClick={() => setAdding(true)}><Icon name="plus" /></button>
      {navigation.slice(2).map(navLink)}
    </nav>

    {menuTrigger && createPortal(<div ref={menuRef} className="popover" role="menu">
      <div className="who"><b>{user.name}</b><span>{user.email}</span></div>
      <NavLink to="/config" role="menuitem" onClick={closeMenu}><Icon name="settings" />Configuración</NavLink>
      <NavLink to="/perfil" role="menuitem" onClick={closeMenu}><Icon name="user" />Mi perfil</NavLink>
      {user.role === 'admin' && <NavLink to="/usuarios" role="menuitem" onClick={closeMenu}><Icon name="shield" />Usuarios</NavLink>}
      <button type="button" role="menuitem" onClick={() => { changeTheme(); closeMenu(); menuTrigger.focus(); }}><Icon name={themeIcon} />{themeLabel}</button>
      <button type="button" className="danger" role="menuitem" onClick={logout}><Icon name="logout" />Cerrar sesión</button>
    </div>, document.body)}

    {adding && <TransactionModal onClose={() => setAdding(false)} onSaved={refresh} />}
  </>;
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
