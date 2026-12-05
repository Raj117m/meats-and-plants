import { useEffect, useRef } from 'react';

// Re-reads a screen's data as soon as a change from another phone arrives.
export function useSyncRefresh(refresh: () => void) {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    const onSync = () => latest.current();
    window.addEventListener('mp-sync', onSync);
    return () => window.removeEventListener('mp-sync', onSync);
  }, []);
}
