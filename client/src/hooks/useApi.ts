import { useEffect, useState } from 'react';

export function useApi<T>(load: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    load(controller.signal)
      .then(setData)
      .catch((cause: unknown) => {
        if ((cause as Error).name !== 'AbortError') setError(cause instanceof Error ? cause.message : 'No se pudieron cargar los datos.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, revision]);
  return { data, error, loading, reload: () => setRevision((x) => x + 1) };
}
