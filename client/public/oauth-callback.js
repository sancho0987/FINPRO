(() => {
  const message = document.getElementById('oauth-message');
  const returnLink = document.getElementById('oauth-return');

  function fail(detail) {
    document.title = 'No se pudo iniciar sesión · FINPRO';
    message.textContent = detail || 'No pudimos completar el inicio de sesión con Google. Inténtalo de nuevo.';
    returnLink.hidden = false;
  }

  function localDestination(value) {
    return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/dashboard';
  }

  async function complete() {
    const query = new URLSearchParams(window.location.search);
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const state = query.get('state');
    const accessToken = fragment.get('access_token');
    const refreshToken = fragment.get('refresh_token');

    // Fragments never reach the server, but remove tokens before any navigation
    // or error state so they cannot remain in browser history or be copied.
    window.history.replaceState(null, document.title, `${window.location.pathname}${window.location.search}`);

    if (fragment.get('error') || !state || !accessToken || !refreshToken) {
      fail();
      return;
    }

    try {
      const response = await fetch('/api/auth/oauth/google/complete', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'FINPRO',
        },
        body: JSON.stringify({ state, accessToken, refreshToken }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) {
        const safeMessage =
          typeof data?.error?.message === 'string' ? data.error.message : 'No pudimos completar el inicio de sesión con Google. Inténtalo de nuevo.';
        const safeCode = typeof data?.error?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(data.error.code) ? ` (${data.error.code})` : '';
        throw new Error(`${safeMessage}${safeCode}`);
      }

      // The server validates and normalizes this destination with safeNext.
      window.location.replace(localDestination(data.next));
    } catch (error) {
      fail(error instanceof Error ? error.message : undefined);
    }
  }

  void complete();
})();
