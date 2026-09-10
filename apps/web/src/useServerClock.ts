import { useEffect, useState } from "react";

/** Keep countdown ticks local; the app and tile tree do not rerender four times per second. */
export function useServerClock(offsetMs: number): number {
  const [time, setTime] = useState(Date.now);
  useEffect(() => {
    const update = () => { if (!document.hidden) setTime(Date.now()); };
    const timer = window.setInterval(update, 250);
    document.addEventListener("visibilitychange", update);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", update); };
  }, []);
  return time + offsetMs;
}
