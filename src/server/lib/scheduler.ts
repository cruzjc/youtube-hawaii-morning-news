import cron, { type ScheduledTask } from "node-cron";
import { makeCronExpression } from "./time";
import type { RunEngine } from "./run-engine";

export class AppScheduler {
  private task: ScheduledTask | null = null;

  constructor(private readonly engine: RunEngine) {}

  start(runTimeHst: string): void {
    this.stop();
    this.task = cron.schedule(
      makeCronExpression(runTimeHst),
      async () => {
        if (this.engine.isRunning()) {
          return;
        }

        try {
          await this.engine.executeRuns();
        } catch {
          return;
        }
      },
      {
        timezone: "Pacific/Honolulu"
      }
    );
  }

  stop(): void {
    this.task?.stop();
    this.task = null;
  }
}
