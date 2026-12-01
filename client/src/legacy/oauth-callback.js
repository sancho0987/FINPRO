import { api } from './api.js';
import { safeNext } from './utils.js';

const state = new URLSearchParams(location.search).get('state');
const fragment = new URLSearchParams(location.hash.slice(1));
const accessToken = fragment.get('access_token');
const refreshToken = fragment.get('refresh_token');
history.replaceState(null, '', location.pathname);

try {
  if (!state || !accessToken || !refreshToken) throw new Error('Respuesta de autenticación incompleta');
  const { next } = await api.post('/api/auth/oauth/google/complete', { state, accessToken, refreshToken }, { silent401: true });
  location.replace(safeNext(next));
} catch {
  location.replace('/login.html?oauthError=1');
}
