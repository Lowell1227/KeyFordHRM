import { Logger } from '@nestjs/common';
import { createHistogram, performance } from 'node:perf_hooks';

const stages = ['lookup', 'verifyIncludingQueue', 'transactionAndLockWait', 'lockedThroughCommit', 'response', 'total'] as const;
type Stage = typeof stages[number];

/** Per-process batches of completed logins only. Never retain requests or emit individual timings. */
export class PasswordLoginTimings {
  private readonly histograms = stages.map(() => createHistogram());

  start() {
    const started = performance.now();
    let previous = started;
    const elapsed = {} as Record<Stage, number>;
    const mark = (stage: Stage) => {
      const now = performance.now();
      elapsed[stage] = now - previous;
      previous = now;
    };
    return {
      mark,
      complete: () => {
        mark('response');
        elapsed.total = previous - started;
        this.record(elapsed);
      },
    };
  }

  private record(elapsed: Record<Stage, number>) {
    try {
      if (!stages.every(stage => Number.isFinite(elapsed[stage]))) return;
      stages.forEach((stage, i) => this.histograms[i].record(Math.max(1, Math.round(elapsed[stage] * 1000))));
      const count = this.histograms[0].count;
      if (count < 100) return;
      const ms = Object.fromEntries(stages.map((stage, i) => {
        const histogram = this.histograms[i];
        return [stage, { p50: histogram.percentile(50) / 1000, p95: histogram.percentile(95) / 1000 }];
      }));
      this.histograms.forEach(histogram => histogram.reset());
      Logger.log({ count, ms }, 'PasswordLoginTimings');
    } catch {
      // Diagnostics must not turn a successful login into an error.
    }
  }
}
