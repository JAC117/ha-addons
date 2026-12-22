import { useEffect, useState } from 'react';

function msUntilNextLocalMidnight(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  return Math.max(1000, next.getTime() - now.getTime());
}

/**
 * The current date and time, refreshed at local midnight and whenever the page becomes
 * visible or regains focus. Views left open overnight (such as a Home Assistant panel or the
 * Companion App) move to the new day instead of showing yesterday's checklist.
 */
export function useCurrentDate(): Date {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const refresh = () => setNow(new Date());
    let timer = 0;
    const scheduleMidnight = () => {
      timer = window.setTimeout(() => {
        refresh();
        scheduleMidnight();
      }, msUntilNextLocalMidnight(new Date()));
    };
    scheduleMidnight();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  return now;
}
