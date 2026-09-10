import { z } from "zod";

export class AppError extends Error {
  constructor(readonly code: string, message: string, readonly statusCode = 400) { super(message); }
}

export function publicError(error: unknown): { code: string; message: string } {
  if (error instanceof AppError) return { code: error.code, message: error.message };
  if (error instanceof z.ZodError) return { code: "INVALID_INPUT", message: "輸入格式不正確，請檢查後再試。" };
  return { code: "ACTION_REJECTED", message: "操作未完成，請重新同步牌局後再試。" };
}

/** Fixed windows with bounded cardinality; never evict active buckets to admit abuse. */
export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; expires: number }>();
  rejected = 0;
  constructor(private readonly maxKeys = 20_000) { }
  take(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
    let bucket = this.buckets.get(key);
    if (bucket && bucket.expires <= now) { this.buckets.delete(key); bucket = undefined; }
    if (!bucket) {
      if (this.buckets.size >= this.maxKeys) this.sweep(now);
      if (this.buckets.size >= this.maxKeys) { this.rejected++; return false; }
      bucket = { count: 0, expires: now + windowMs };
      this.buckets.set(key, bucket);
    }
    if (++bucket.count > limit) { this.rejected++; return false; }
    return true;
  }
  sweep(now: number): void { for (const [key, value] of this.buckets) if (value.expires <= now) this.buckets.delete(key); }
  get size(): number { return this.buckets.size; }
}

const seat = z.number().int().min(0).max(3);
const tileId = z.string().min(1).max(100);
const tileIds = z.array(tileId).max(4).refine((ids) => new Set(ids).size === ids.length);
export const socketSchemas = {
  "room.ready": z.object({ ready: z.boolean() }).strict(),
  "room.addBot": z.object({ seatIndex: seat }).strict(),
  "room.clearSeat": z.object({ seatIndex: seat }).strict(),
  "room.leave": z.undefined(),
  "game.discard": z.object({ tileId }).strict(),
  "game.claim": z.object({ type: z.enum(["chow", "pong", "kong", "win", "pass"]), tileIds: tileIds.optional() }).strict(),
  "game.kong": z.object({ tileIds, meldId: tileId.optional() }).strict(),
  "game.declareTing": z.undefined(),
  "game.declareRiichi": z.undefined(),
  "game.resync": z.undefined()
};

export interface RuntimeLimits {
  sessionIdleMs: number;
  roomIdleMs: number;
  maxSessions: number;
  maxRooms: number;
  maxSpectators: number;
  maxConnections: number;
  maxMemoryEvents: number;
  maxQueuedEvents: number;
}
export const defaultLimits: RuntimeLimits = {
  sessionIdleMs: 86_400_000, roomIdleMs: 1_800_000, maxSessions: 10_000,
  maxRooms: 100, maxSpectators: 20, maxConnections: 1_000,
  maxMemoryEvents: 10_000, maxQueuedEvents: 1_000
};

export function readLimits(env: NodeJS.ProcessEnv): RuntimeLimits {
  const limits = { ...defaultLimits };
  for (const key of Object.keys(limits) as (keyof RuntimeLimits)[]) {
    const envKey = `MAHJONG_${key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}`;
    if (env[envKey] === undefined) continue;
    const value = Number(env[envKey]);
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${envKey} must be a positive integer`);
    limits[key] = value;
  }
  return limits;
}
