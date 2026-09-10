import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { availableParallelism } from "node:os";
import type { LegalAction, PrivatePlayerState } from "@taiwan-mahjong/shared";
import { chooseBotClaimAction, chooseBotTurnAction, type BotDecisionContext } from "./bot-policy.js";

// No CoreGame crosses this boundary: each task contains only the bot's private state and visible context.
export type BotTask = { kind: "turn" | "claim"; privateState: PrivatePlayerState; context: BotDecisionContext; actions: LegalAction[] };
type Job = { task: BotTask; resolve: (action: LegalAction | undefined) => void; reject: (error: Error) => void };
export class BotWorkers {
  private readonly workers: { worker: Worker; job?: Job; timer?: NodeJS.Timeout }[] = [];
  private readonly queue: Job[] = [];
  private stopped = false;
  private readonly workerUrl = new URL("./bot-worker.js", import.meta.url);
  constructor(size = Number(process.env.MAHJONG_BOT_WORKERS ?? Math.min(4, Math.max(1, availableParallelism() - 1)))) {
    if (!Number.isInteger(size) || size < 1 || size > 4) throw new Error("MAHJONG_BOT_WORKERS must be between 1 and 4");
    // tsx/Vitest source mode can run before a build; production always uses the compiled workers.
    if (existsSync(this.workerUrl)) for (let index = 0; index < size; index++) this.spawn();
  }
  private spawn(): void {
    const slot: { worker: Worker; job?: Job; timer?: NodeJS.Timeout } = { worker: new Worker(this.workerUrl) };
    this.workers.push(slot);
    slot.worker.on("message", (message: { result?: LegalAction; error?: boolean }) => {
      if (slot.timer) clearTimeout(slot.timer);
      const job = slot.job;
      delete slot.job; delete slot.timer;
      if (message.error) job?.reject(new Error("Bot worker failed")); else job?.resolve(message.result);
      this.dispatch();
    });
    const failed = () => {
      if (!this.workers.includes(slot)) return;
      if (slot.timer) clearTimeout(slot.timer);
      slot.job?.reject(new Error("Bot worker stopped"));
      this.workers.splice(this.workers.indexOf(slot), 1);
      void slot.worker.terminate();
      if (!this.stopped) { this.spawn(); this.dispatch(); }
    };
    slot.worker.on("error", failed);
    slot.worker.on("exit", failed);
  }
  run(task: BotTask): Promise<LegalAction | undefined> {
    if (this.stopped) return Promise.reject(new Error("Bot pool closed"));
    if (!this.workers.length) return Promise.resolve(task.kind === "turn" ? chooseBotTurnAction(task.privateState, task.context) : chooseBotClaimAction(task.actions, task.privateState, task.context));
    if (this.queue.length >= 100) return Promise.reject(new Error("Bot queue full"));
    const result = new Promise<LegalAction | undefined>((resolve, reject) => this.queue.push({ task, resolve, reject }));
    this.dispatch(); return result;
  }
  private dispatch(): void {
    for (const slot of this.workers) {
      if (slot.job || !this.queue.length) continue;
      slot.job = this.queue.shift()!;
      slot.timer = setTimeout(() => { void slot.worker.terminate(); }, 10_000);
      slot.worker.postMessage(slot.job.task);
    }
  }
  async close(): Promise<void> {
    this.stopped = true;
    for (const job of this.queue.splice(0)) job.reject(new Error("Bot pool closed"));
    await Promise.all(this.workers.map((slot) => slot.worker.terminate()));
  }
}
