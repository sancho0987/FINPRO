import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { Avatar } from '../components/Avatar';
import { AvatarEditor } from '../components/AvatarEditor';
import { Dialog } from '../components/Dialog';
import { Icon } from '../components/Icon';
import { useAuth } from '../contexts/AuthContext';
import { dateLabel } from '../lib';

export function ProfilePage() {
  const { user, sharedHouseholds, refresh } = useAuth();
  const [editingAvatar, setEditingAvatar] = useState(false);
  const [dialog, setDialog] = useState<'sessions' | 'delete'>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  if (!user) return null;
  const run = async (action: () => Promise<unknown>, success: string) => {
    setError(''); setMessage(''); setBusy(true);
    try { await action(); setMessage(success); setDialog(undefined); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo completar la acción.'); }
    finally { setBusy(false); }
  };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => { await api.patch('/api/auth/me', Object.fromEntries(form)); await refresh(); }, 'Perfil actualizado');
  };
  const password = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const node = event.currentTarget;
    const form = new FormData(node);
    const newPassword = form.get('newPassword');
    if (newPassword !== form.get('repeat')) { setError('Las contraseñas no coinciden.'); return; }
    void run(async () => { await api.post('/api/auth/change-password', { currentPassword: form.get('currentPassword'), newPassword }); node.reset(); }, 'Contraseña actualizada');
  };
  const deleteAccount = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const password = new FormData(event.currentTarget).get('password');
    void run(async () => { await api.del('/api/auth/me', { password }, { silent401: true }); window.location.assign('/login'); }, '');
  };
  return <>
    <div className="page-head"><div><h1>Mi perfil</h1><p>Datos de tu cuenta y seguridad</p></div></div>
    {error && !dialog && <p className="form-error" role="alert">{error}</p>}{message && <p className="form-ok" role="status">{message}</p>}
    <div className="grid-2">
      <section className="panel">
        <div className="panel-head"><h2>Datos personales</h2><span className={`pill ${user.role === 'admin' ? 'info' : ''}`}>{user.role === 'admin' ? 'Administrador' : 'Usuario'}</span></div>
        <div className="profile-avatar-row"><Avatar value={user.avatar} name={user.name} size={68} showDefault />
          <div className="profile-avatar-actions"><button className="btn btn-ghost btn-sm" type="button" onClick={() => setEditingAvatar(true)}>✦ Personalizar avatar</button>
            {user.createdAt && <div className="muted profile-date">Cuenta creada el {dateLabel(user.createdAt, { day: 'numeric', month: 'long', year: 'numeric' })}</div>}</div>
        </div>
        <form onSubmit={save}><div className="field"><label htmlFor="profile-name">Nombre</label><input id="profile-name" className="input" name="name" defaultValue={user.name} maxLength={80} required /></div>
          <div className="field"><label htmlFor="profile-email">Correo electrónico</label><input id="profile-email" className="input" name="email" type="email" defaultValue={user.email} required /></div><button className="btn btn-primary" disabled={busy}>Guardar cambios</button>
        </form>
      </section>
      <section className="panel"><div className="panel-head"><h2>Cambiar contraseña</h2></div>
        <form onSubmit={password}>
          <PasswordField name="currentPassword" label="Contraseña actual" current />
          <PasswordField name="newPassword" label="Nueva contraseña"><span className="hint">Mínimo 8 caracteres, con letras y números.</span></PasswordField>
          <div className="field"><label htmlFor="profile-repeat">Repetir nueva contraseña</label><input id="profile-repeat" className="input" name="repeat" type="password" autoComplete="new-password" required /></div>
          <button className="btn btn-primary" disabled={busy}>Actualizar contraseña</button>
        </form>
      </section>
    </div>
    <section className="panel mb"><div className="panel-head"><h2>Sesiones</h2></div>
      <div className="action-row"><div><b>Cerrar sesión en otros dispositivos</b><span>Termina todas las sesiones abiertas excepto esta.</span></div><button className="btn btn-ghost btn-sm" type="button" onClick={() => { setError(''); setDialog('sessions'); }}>Cerrar otras sesiones</button></div>
    </section>
    {sharedHouseholds && <section className="panel mb"><div className="panel-head"><h2>Datos financieros personales</h2></div><div className="action-row"><span>Exporta tus movimientos y presupuestos personales.</span><a className="btn btn-ghost btn-sm" href="/api/data/export.json?visibility=personal" download>Descargar JSON</a></div></section>}
    <section className="panel danger-zone"><div className="panel-head"><h2>Zona de peligro</h2></div><div className="action-row"><div><b>Eliminar mi cuenta</b><span>Borra tu cuenta y todos tus datos de forma permanente.</span></div><button className="btn btn-danger" type="button" onClick={() => { setError(''); setDialog('delete'); }}>Eliminar cuenta</button></div></section>
    {editingAvatar && <AvatarEditor avatar={user.avatar} name={user.name} onClose={() => setEditingAvatar(false)} save={async (value) => { await api.patch('/api/auth/me/avatar', value); await refresh(); }} />}
    {dialog && <Dialog title={dialog === 'delete' ? 'Eliminar cuenta' : 'Cerrar otras sesiones'} busy={busy} onClose={() => { setError(''); setDialog(undefined); }}>
      {error && <p className="form-error" role="alert">{error}</p>}
      <form onSubmit={dialog === 'delete' ? deleteAccount : (event) => { event.preventDefault(); void run(() => api.post('/api/auth/logout-others'), 'Se cerraron las otras sesiones'); }}>
        <p>{dialog === 'delete' ? 'Se borrarán tu cuenta y todos tus datos para siempre. Confirma con tu contraseña.' : 'Se cerrará tu sesión en todos los demás dispositivos.'}</p>
        {dialog === 'delete' && <PasswordField name="password" label="Contraseña" current />}
        <div className="modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setError(''); setDialog(undefined); }}>Cancelar</button>
          <button className={`btn ${dialog === 'delete' ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>{dialog === 'delete' ? 'Eliminar mi cuenta' : 'Cerrar sesiones'}</button></div>
      </form>
    </Dialog>}
  </>;
}

function PasswordField({ name, label, current = false, children }: { name: string; label: string; current?: boolean; children?: import('react').ReactNode }) {
  const [visible, setVisible] = useState(false);
  return <div className="field"><label htmlFor={`profile-${name}`}>{label}</label><div className="input-wrap">
    <input className="input" id={`profile-${name}`} name={name} type={visible ? 'text' : 'password'} autoComplete={current ? 'current-password' : 'new-password'} required />
    <button type="button" className="btn btn-icon toggle" aria-label={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'} onClick={() => setVisible(!visible)}><Icon name={visible ? 'eyeoff' : 'eye'} /></button>
  </div>{children}</div>; 
}
