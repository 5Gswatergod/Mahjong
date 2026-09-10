import { nanoid } from "nanoid";
import { AppError } from "./security.js";
import type { GuestAuthResponse } from "@taiwan-mahjong/shared";

export interface GuestSession extends GuestAuthResponse { lastActiveAt: number; }
export class GuestSessions {
  private readonly sessions = new Map<string, GuestSession>();
  private readonly connections = new Map<string, number>();
  constructor(private readonly capacity: number, private readonly idleMs: number, private readonly now: () => number) { }
  get size(): number { return this.sessions.size; }
  get(token: string): GuestSession | undefined { return this.sessions.get(token); }
  clear(): void { this.sessions.clear(); this.connections.clear(); }
  retain(token: string): void {
    if (this.sessions.has(token)) this.connections.set(token, (this.connections.get(token) ?? 0) + 1);
  }
  release(token: string): void {
    const count = this.connections.get(token) ?? 0;
    if (count > 1) this.connections.set(token, count - 1);
    else this.connections.delete(token);
    const session = this.sessions.get(token);
    if (session) session.lastActiveAt = this.now();
  }
  create(name?: string): GuestAuthResponse {
    this.sweep(this.now());
    if (this.size >= this.capacity) throw new AppError("CAPACITY", "訪客人數已達上限，請稍後再試。", 503);
    const playerId = `player_${nanoid(10)}`;
    const session = { playerId, name: name ?? `牌友${playerId.slice(-4)}`, token: `guest_${nanoid(32)}` };
    this.sessions.set(session.token, { ...session, lastActiveAt: this.now() });
    return session;
  }
  authenticate(authorization: string | undefined): GuestSession | undefined {
    const token = authorization ? /^Bearer\s+(guest_[A-Za-z0-9_-]{32})$/i.exec(authorization)?.[1] : undefined;
    const session = token ? this.sessions.get(token) : undefined;
    if (!session) return undefined;
    if (!this.connections.has(session.token) && this.now() - session.lastActiveAt >= this.idleMs) { this.sessions.delete(session.token); return undefined; }
    session.lastActiveAt = this.now();
    return session;
  }
  sweep(now: number): void {
    for (const [token, session] of this.sessions) if (!this.connections.has(token) && now - session.lastActiveAt >= this.idleMs) this.sessions.delete(token);
  }
}
