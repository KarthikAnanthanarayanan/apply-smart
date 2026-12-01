import type { ScoringOutcome } from "../matching/scoreMatches.js";

export type SettledScoring = ScoringOutcome | "failed";

// Follows one nightly run in this worker, and logs what it used once its last scoring job settles: the generation
// requests each step sent, and the users scoring skipped. It's held in memory, so a run the worker restarted during
// counts from the restart.
export class NightlyReport {
  private baseline = new Map<string, number>();
  private since: "run" | "restart" = "restart";
  private inactive = 0;
  private queued = 0;
  private outcomes = new Map<SettledScoring, number>();
  private open = false;

  constructor(
    private readonly requestsByStep: () => Map<string, number>, // generation requests since the process started
    private readonly backgroundUsedToday: () => number,
    private readonly backgroundBudget: () => number,
    private readonly log: (line: string) => void = console.log,
  ) {}

  // The night's first step has started.
  start(): void {
    this.reset();
    this.baseline = this.requestsByStep();
    this.since = "run";
  }

  // Scoring was queued for queued users; inactive were left out. With nothing queued the run is over.
  scoringDispatched(queued: number, inactive: number): void {
    if (!this.open) this.reset();
    this.inactive = inactive;
    this.queued = queued;
    if (queued === 0) this.finish();
  }

  // The dispatch queued nothing because generation was already used up for the day.
  scoringPaused(): void {
    if (!this.open) this.reset();
    this.finish();
  }

  // A nightly scoring job finished for good: it succeeded, or failed its last attempt.
  scoringSettled(outcome: SettledScoring): void {
    if (!this.open) return;
    this.outcomes.set(outcome, (this.outcomes.get(outcome) ?? 0) + 1);
    const settled = [...this.outcomes.values()].reduce((sum, n) => sum + n, 0);
    if (settled >= this.queued) this.finish();
  }

  summary(): string {
    const used = [...this.requestsByStep()]
      .map(([step, count]) => [step, count - (this.baseline.get(step) ?? 0)] as const)
      .filter(([, count]) => count > 0);
    const total = used.reduce((sum, [, count]) => sum + count, 0);
    const byStep = used.length > 0 ? ` (${used.map(([step, count]) => `${step} ${count}`).join(", ")})` : "";
    const count = (outcome: SettledScoring) => this.outcomes.get(outcome) ?? 0;
    return (
      `Nightly run finished: ${total} generation requests${this.since === "restart" ? " since the worker restarted" : ""}${byStep}, ` +
      `background budget ${this.backgroundUsedToday()}/${this.backgroundBudget()} used today. ` +
      `Scoring: ${this.queued} users queued, ${count("scored")} scored, ${this.inactive} skipped as inactive, ` +
      `${count("nothing new")} with nothing new, ${count("nothing to score")} not ready to score, ` +
      `${count("generation used up")} left for the next run, ${count("profile changed")} stopped for a profile change, ` +
      `${count("failed")} failed`
    );
  }

  private reset(): void {
    this.inactive = 0;
    this.queued = 0;
    this.outcomes = new Map();
    this.open = true;
  }

  private finish(): void {
    this.log(this.summary());
    this.open = false;
    this.since = "restart";
    this.baseline = this.requestsByStep();
  }
}
