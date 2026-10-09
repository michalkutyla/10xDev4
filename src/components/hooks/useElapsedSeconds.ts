import { useEffect, useState } from "react";

/**
 * Whole seconds elapsed since `running` last became true, ticking once per second.
 * Starts at 0 when `running` switches on and resets to 0 when it switches off.
 */
export function useElapsedSeconds(running: boolean): number {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (!running) return;

    const startedAt = Date.now();
    const timer = setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);

    return () => {
      clearInterval(timer);
      setSeconds(0);
    };
  }, [running]);

  return seconds;
}
