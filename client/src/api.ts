export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields: Record<string, string> = {}
  ) {
    super(message);
  }
}

type RequestOptions = { silent401?: boolean; signal?: AbortSignal };
let onUnauthorized: () => void = () => undefined;

export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

function query(params: Record<string, string | number | boolean | undefined | null> = {}) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') q.set(key, String(value));
  });
  return q.size ? `?${q}` : '';
}

async function request<T>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  const headers: HeadersInit = { 'X-Requested-With': 'FINPRO' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers,
      signal: options.signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError(0, 'NETWORK', 'No se pudo conectar con el servidor. Revisa tu conexión.');
  }
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json().catch(() => null) : null;
  if (!response.ok) {
    const error = data?.error ?? {};
    if (response.status === 401 && !options.silent401) onUnauthorized();
    throw new ApiError(response.status, error.code ?? 'ERROR', error.message ?? 'Ocurrió un error inesperado.', error.fields ?? {});
  }
  return data as T;
}

async function download(path: string, params?: Record<string, string | number | boolean | undefined | null>) {
  const response = await fetch(path + query(params), { credentials: 'same-origin', headers: { 'X-Requested-With': 'FINPRO' } });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new ApiError(response.status, data?.error?.code ?? 'EXPORT_ERROR', data?.error?.message ?? 'No se pudo preparar la descarga.');
  }
  const contentDisposition = response.headers.get('content-disposition') ?? '';
  const filename = /filename="?([^";]+)"?/i.exec(contentDisposition)?.[1] ?? 'finpro-reporte';
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const api = {
  get: <T>(path: string, params?: Record<string, string | number | boolean | undefined | null>, options?: RequestOptions) =>
    request<T>('GET', path + query(params), undefined, options),
  post: <T>(path: string, body: unknown = {}, options?: RequestOptions) => request<T>('POST', path, body, options),
  put: <T>(path: string, body: unknown, options?: RequestOptions) => request<T>('PUT', path, body, options),
  patch: <T>(path: string, body: unknown, options?: RequestOptions) => request<T>('PATCH', path, body, options),
  del: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('DELETE', path, body, options),
  download,
  url: (path: string, params?: Record<string, string | number | boolean | undefined | null>) => path + query(params),
};
