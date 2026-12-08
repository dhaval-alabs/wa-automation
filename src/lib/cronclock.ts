// How long each step of the every-minute job took.
//
// The job's host logs are not always readable by whoever is debugging it, so
// the route keeps the last run's timings in platform settings (cron_last_run).
// That is how a step that eats the whole minute gets found.

export interface StepClock {
  /** Charge the time since the previous lap (or the start) to `name`. */
  lap(name: string): void;
  readonly steps: Record<string, number>;
}

export function stepClock(now: () => number = Date.now): StepClock {
  let last = now();
  const steps: Record<string, number> = {};
  return {
    lap(name: string) {
      const t = now();
      steps[name] = (steps[name] ?? 0) + (t - last);
      last = t;
    },
    steps,
  };
}

/** The `n` slowest steps, slowest first; steps that took no time are left out. */
export function slowestSteps(steps: Record<string, number>, n = 5): [string, number][] {
  return Object.entries(steps).filter(([, ms]) => ms > 0).sort((a, b) => b[1] - a[1]).slice(0, n);
}
