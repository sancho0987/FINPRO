(() => {
  const message = document.getElementById('auth-callback-message');
  const returnLink = document.getElementById('auth-callback-return');
  const type = new URLSearchParams(window.location.search).get('type');
  const isRecovery = type === 'recovery';

  function fail(detail) {
    document.title = 'No se pudo completar la operación · FINPRO';
    message.textContent =
      detail ||
      (isRecovery ? 'No pudimos validar el enlace de recuperación. Solicita uno nuevo.' : 'No pudimos verificar tu correo. Solicita un nuevo enlace.');
    returnLink.href = isRecovery ? '/forgot' : '/login';
    returnLink.textContent = isRecovery ? 'Solicitar otro enlace' : 'Volver a iniciar sesión';
    returnLink.hidden = false;
  }

  function localDestination(value, fallback) {
    return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : fallback;
  }

  async function complete() {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const accessToken = fragment.get('access_token');
    const refreshToken = fragment.get('refresh_token');
    const endpoint = isRecovery ? '/api/auth/recovery/complete' : '/api/auth/confirm-email/complete';

    // A fragment is never sent to the server, but remove its tokens before
    // rendering an error or redirecting so they never stay in browser history.
    window.history.replaceState(null, document.title, window.location.pathname + window.location.search);

    if ((type !== 'signup' && type !== 'recovery') || fragment.get('error') || !accessToken || !refreshToken) {
      fail();
      return;
    }
    message.textContent = isRecovery ? 'Estamos preparando el cambio de contraseña…' : 'Estamos confirmando tu correo…';

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FINPRO' },
        body: JSON.stringify({ accessToken, refreshToken }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) throw new Error(typeof data?.error?.message === 'string' ? data.error.message : 'No pudimos completar la operación.');
      window.location.replace(localDestination(data.next, isRecovery ? '/reset?recovery=1' : '/dashboard'));
    } catch (error) {
      fail(error instanceof Error ? error.message : undefined);
    }
  }

  void complete();
})();
