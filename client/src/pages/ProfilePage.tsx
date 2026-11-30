import { FormEvent, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { useNavigate } from 'react-router-dom';

export function ProfilePage() {
  const { user, refresh } = useAuth();
  const navigate = useNavigate();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    try {
      await api.patch('/api/auth/me', { name: f.get('name'), email: f.get('email') });
      await refresh();
      setMessage('Perfil actualizado.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo actualizar el perfil.');
    }
  };
  const password = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    try {
      await api.post('/api/auth/change-password', { currentPassword: f.get('currentPassword'), newPassword: f.get('newPassword') });
      event.currentTarget.reset();
      setMessage('Contraseña actualizada.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo actualizar la contraseña.');
    }
  };
  const others = async () => {
    if (!confirm('¿Cerrar sesión en los demás dispositivos?')) return;
    try {
      await api.post('/api/auth/logout-others');
      setMessage('Se cerraron las otras sesiones.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron cerrar las sesiones.');
    }
  };
  const remove = async () => {
    const password = prompt('Confirma tu contraseña para eliminar tu cuenta:');
    if (!password || !confirm('Esta acción elimina tu cuenta y todos tus datos. ¿Continuar?')) return;
    try {
      await api.del('/api/auth/me', { password }, { silent401: true });
      navigate('/login', { replace: true });
      window.location.reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo eliminar la cuenta.');
    }
  };
  if (!user) return null;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Mi perfil</h1>
          <p>Gestiona tus datos y seguridad.</p>
        </div>
      </div>
      {error && <p className="form-error">{error}</p>}
      {message && <p className="alert info">{message}</p>}
      <div className="grid-2">
        <form className="panel" onSubmit={saveProfile}>
          <div className="panel-head">
            <h2>Datos personales</h2>
            <span className="pill">{user.role === 'admin' ? 'Administrador' : 'Usuario'}</span>
          </div>
          <div className="field">
            <label>Nombre</label>
            <input className="input" name="name" defaultValue={user.name} required />
          </div>
          <div className="field">
            <label>Correo</label>
            <input className="input" name="email" type="email" defaultValue={user.email} required />
          </div>
          <button className="btn btn-primary">Guardar perfil</button>
        </form>
        <form className="panel" onSubmit={password}>
          <div className="panel-head">
            <h2>Contraseña</h2>
          </div>
          <div className="field">
            <label>Contraseña actual</label>
            <input className="input" name="currentPassword" type="password" required />
          </div>
          <div className="field">
            <label>Nueva contraseña</label>
            <input className="input" name="newPassword" type="password" minLength={8} required />
          </div>
          <button className="btn btn-primary">Actualizar contraseña</button>
        </form>
      </div>
      <section className="panel mb">
        <div className="panel-head">
          <h2>Sesiones</h2>
        </div>
        <div className="action-row">
          <div>
            <b>Cerrar sesión en otros dispositivos</b>
            <span>Termina las demás sesiones abiertas.</span>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={others}>
            Cerrar otras sesiones
          </button>
        </div>
      </section>
      <section className="panel danger-zone">
        <div className="panel-head">
          <h2>Zona de peligro</h2>
        </div>
        <div className="action-row">
          <div>
            <b>Eliminar mi cuenta</b>
            <span>Borra tu cuenta y datos de forma permanente.</span>
          </div>
          <button className="btn btn-danger" onClick={remove}>
            Eliminar cuenta
          </button>
        </div>
      </section>
    </>
  );
}
