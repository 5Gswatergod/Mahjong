import { AppError } from "./security.js";
import type { EventStore, PersistedEvent } from "./event-store.js";

/** Per-room serialization, including asynchronous audit-before-close operations. */
export class RoomQueue {
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly counts = new Map<string, number>();
  run<T>(key: string, action: () => T | Promise<T>): Promise<T> {
    const count = this.counts.get(key) ?? 0;
    if (count >= 64) return Promise.reject(new AppError("ROOM_BUSY", "房間忙碌中，請稍後再試。", 429));
    this.counts.set(key, count + 1);
    const next = (this.tails.get(key) ?? Promise.resolve()).catch(() => { }).then(action);
    this.tails.set(key, next);
    const clean = () => {
      const remaining = (this.counts.get(key) ?? 1) - 1;
      if (remaining) this.counts.set(key, remaining); else this.counts.delete(key);
      if (this.tails.get(key) === next) this.tails.delete(key);
    };
    void next.then(clean, clean);
    return next;
  }
  async drain(): Promise<void> { await Promise.allSettled([...this.tails.values()]); }
  get size(): number { return this.tails.size; }
}

export class EventWriter {
  private readonly queue: { event: PersistedEvent; resolve: (ok: boolean) => void }[] = [];
  private running = false;
  private stopped = false;
  private drainWaiters: (() => void)[] = [];
  lost = 0;
  failures = 0;
  degraded = false;
  constructor(private readonly store: EventStore, private readonly capacity = 1_000) { }
  get pending(): number { return this.queue.length + Number(this.running); }
  enqueue(event: PersistedEvent): Promise<boolean> {
    if (this.stopped || this.pending >= this.capacity) {
      this.lost++; this.degraded = true;
      return Promise.resolve(false);
    }
    // Detach payloads from mutable game state before deferred serialization.
    const copy = structuredClone(event);
    const result = new Promise<boolean>((resolve) => this.queue.push({ event: copy, resolve }));
    void this.flush();
    return result;
  }
  private async flush(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        const item = this.queue.shift()!;
        let ok = false;
        for (let attempt = 0; attempt < 3; attempt++) {
          try { await this.store.append(item.event); ok = true; break; }
          catch { this.failures++; this.degraded = true; }
        }
        if (!ok) this.lost++;
        else this.degraded = false;
        item.resolve(ok);
      }
    } finally {
      this.running = false;
      for (const resolve of this.drainWaiters.splice(0)) resolve();
    }
  }
  async close(timeoutMs = 5_000): Promise<void> {
    this.stopped = true;
    if (!this.pending) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      new Promise<void>((resolve) => this.drainWaiters.push(resolve)),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); })
    ]);
    if (timer) clearTimeout(timer);
    for (const item of this.queue.splice(0)) { this.lost++; item.resolve(false); }
  }
}
