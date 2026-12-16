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

/**
 * The every-minute job's slow lane: steps that already limit themselves to once
 * an hour or less often (knowledge refresh every 6 h, Instagram tokens daily,
 * ad archive every 6 h, health hourly, escalation sweep monthly, bot auto-resume
 * after 12 quiet hours, daily digest once a day). Asking them every minute only
 * ever found "not yet", so they are asked one minute in five. Nothing that sends
 * a message or that a person is waiting on belongs here.
 */
export const SLOW_EVERY_MINUTES = 5;
export const SLOW_STEPS: ReadonlySet<string> = new Set([
  "kbSync", "igTokens", "adsArchive", "health", "escalationSweep", "botResume", "dailyDigest",
]);
/** Is the tick that started at `at` (ms) one of the slow lane's? By the clock, so every business's pass agrees. */
export function slowTick(at: number): boolean {
  return new Date(at).getUTCMinutes() % SLOW_EVERY_MINUTES === 0;
}
