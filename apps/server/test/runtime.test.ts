import { describe, expect, it } from "vitest";
import { EventWriter, RoomQueue } from "../src/runtime.js";
import { MemoryEventStore, type PersistedEvent } from "../src/event-store.js";
import { RateLimiter } from "../src/security.js";

const event: PersistedEvent = { id: "event", roomCode: "ROOM", type: "test", payload: { ready: true }, createdAt: 1 };
describe("bounded runtime resources", () => {
  it("serializes a room across awaits and recovers after failure", async () => {
    const queue = new RoomQueue();
    const order: number[] = [];
    let release!: () => void;
    const first = queue.run("room", async () => { order.push(1); await new Promise<void>((resolve) => { release = resolve; }); order.push(2); throw new Error("expected"); });
    const second = queue.run("room", () => order.push(3));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual([1]);
    release();
    await expect(first).rejects.toThrow("expected");
    await second;
    expect(order).toEqual([1, 2, 3]);
    await queue.drain();
    expect(queue.size).toBe(0);
  });
  it("retries writes, copies mutable payloads, and limits memory retention", async () => {
    const store = new MemoryEventStore(2);
    let attempts = 0;
    const writer = new EventWriter({ init: async () => {}, append: async (value) => { if (++attempts === 1) throw new Error("temporary"); await store.append(value); } }, 4);
    const mutable = { ...event, payload: { ready: true } };
    const pending = writer.enqueue(mutable);
    mutable.payload.ready = false;
    expect(await pending).toBe(true);
    expect(store.events[0]?.payload).toEqual({ ready: true });
    await writer.enqueue({ ...event, id: "two" });
    await writer.enqueue({ ...event, id: "three" });
    expect(store.events).toHaveLength(2);
    expect(writer.failures).toBe(1);
    await writer.close();
  });
  it("bounds in-flight writes, counts lost events, and fails closed at limiter capacity", async () => {
    let release!: () => void;
    const writer = new EventWriter({ init: async () => {}, append: () => new Promise<void>((resolve) => { release = resolve; }) }, 1);
    const first = writer.enqueue(event);
    expect(await writer.enqueue(event)).toBe(false);
    expect(writer.lost).toBe(1);
    release(); await first; await writer.close();
    const limiter = new RateLimiter(1);
    expect(limiter.take("a", 1, 100, 0)).toBe(true);
    expect(limiter.take("b", 1, 100, 0)).toBe(false);
    expect(limiter.take("a", 1, 100, 0)).toBe(false);
    expect(limiter.take("b", 1, 100, 101)).toBe(true);
  });
});
