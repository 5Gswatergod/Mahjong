import { afterEach, describe, expect, it, vi } from "vitest";
import { io, type Socket } from "socket.io-client";
import { createMahjongServer, type ServerOptions } from "../src/server.js";
import { MemoryEventStore } from "../src/event-store.js";
import { RateLimiter } from "../src/security.js";
import { createGame, createTileFromKey } from "@taiwan-mahjong/game-core";
import type { ActionResult, GuestAuthResponse, RoomSnapshot } from "@taiwan-mahjong/shared";

const running: Awaited<ReturnType<typeof createMahjongServer>>[] = [];
const clients: Socket[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  clients.splice(0).forEach((client) => client.disconnect());
  await Promise.all(running.splice(0).map((app) => app.close()));
});
async function setup(options: ServerOptions = {}) {
  const app = await createMahjongServer({ logger: false, eventStore: new MemoryEventStore(), ...options });
  running.push(app);
  const url = await app.fastify.listen({ port: 0, host: "127.0.0.1" });
  const guest = async () => (await app.fastify.inject({ method: "POST", url: "/api/auth/guest", payload: {} })).json<GuestAuthResponse>();
  const host = await guest();
  const headers = { authorization: `Bearer ${host.token}` };
  const room = (await app.fastify.inject({ method: "POST", url: "/api/rooms", headers, payload: {} })).json<RoomSnapshot>();
  async function connect(identity = host, spectator = false, extraHeaders?: Record<string, string>) {
    const client = io(url, { transports: ["websocket"], reconnection: false, extraHeaders, auth: { token: identity.token, roomCode: room.code, spectator } });
    clients.push(client);
    await new Promise<void>((resolve, reject) => { client.once("connect", () => resolve()); client.once("connect_error", reject); });
    return client;
  }
  return { app, url, host, headers, room, connect, guest };
}
function action(socket: Socket, name: string, payload?: unknown): Promise<ActionResult> {
  return new Promise((resolve, reject) => {
    const callback = (error: Error | null, result: ActionResult) => error ? reject(error) : resolve(result);
    if (payload === undefined) socket.timeout(3000).emit(name, callback);
    else socket.timeout(3000).emit(name, payload, callback);
  });
}
function event<T>(socket: Socket, name: string, predicate: (value: T) => boolean = () => true): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(name, listener); reject(new Error(`Timeout: ${name}`)); }, 10_000);
    const listener = (value: T) => { if (predicate(value)) { clearTimeout(timer); socket.off(name, listener); resolve(value); } };
    socket.on(name, listener);
  });
}

describe("real HTTP and Socket boundaries", () => {
  it("keeps connected spectators active even when idle TTL is shorter than the maintenance interval", async () => {
    let now = 1000;
    const { app, connect, guest } = await setup({ now: () => now, limits: { sessionIdleMs: 50 }, maintenanceIntervalMs: 30_000 });
    const spectator = await connect(undefined, true);
    now += 100;
    await guest(); // Guest creation also sweeps expired sessions.
    expect(await action(spectator, "game.resync")).toEqual({ ok: true });
    const disconnected = new Promise<void>((resolve) => app.io.sockets.sockets.get(spectator.id!)!.once("disconnect", () => resolve()));
    spectator.disconnect(); await disconnected;
    now += 100;
    app.sweep();
    expect(app.diagnostics().sessions).toBe(0);
  });

  it("trusts forwarded clients only through the configured proxy and stops at the nearest untrusted hop", async () => {
    const app = await createMahjongServer({ logger: false, eventStore: new MemoryEventStore(), trustProxy: ["172.30.251.2"] });
    running.push(app);
    app.fastify.get("/test/client-address", async (request) => ({ ip: request.ip }));
    const direct = await app.fastify.inject({ url: "/test/client-address", remoteAddress: "192.0.2.1", headers: { "x-forwarded-for": "198.51.100.1" } });
    expect(direct.json().ip).toBe("192.0.2.1");
    const proxied = await app.fastify.inject({ url: "/test/client-address", remoteAddress: "172.30.251.2", headers: { "x-forwarded-for": "198.51.100.1, 192.0.2.1" } });
    expect(proxied.json().ip).toBe("192.0.2.1");
  });

  it.each([
    { trustProxy: ["127.0.0.1/32"], expected: ["192.0.2.1", "192.0.2.2"] },
    { trustProxy: ["192.0.2.254"], expected: ["127.0.0.1", "127.0.0.1"] },
    { trustProxy: [], expected: ["127.0.0.1", "127.0.0.1"] }
  ])("keys socket handshake limits by the nearest untrusted hop with $trustProxy", async ({ trustProxy, expected }) => {
    const { connect } = await setup({ trustProxy });
    const take = vi.spyOn(RateLimiter.prototype, "take");
    for (const client of ["192.0.2.1", "192.0.2.2"]) {
      await connect(undefined, true, { "x-forwarded-for": `198.51.100.1, ${client}` });
    }
    const keys = take.mock.calls.map(([key]) => key).filter((key) => key.startsWith("connect:"));
    expect(keys).toEqual(expected.map((address) => `connect:${address}`));
  });

  it("serves HSTS for the configured HTTPS site without trusting a spoofed protocol", async () => {
    const secure = await setup({ webOrigin: "https://mahjong.example" });
    expect((await secure.app.fastify.inject("/health")).headers["strict-transport-security"]).toBe("max-age=31536000");
    const local = await setup({ webOrigin: "http://localhost:5173" });
    expect((await local.app.fastify.inject({ url: "/health", headers: { "x-forwarded-proto": "https" } })).headers["strict-transport-security"]).toBeUndefined();
  });

  it("rechecks a queued HTTP mutation after audit-backed room closure", async () => {
    let release!: () => void;
    let started!: () => void;
    const auditStarted = new Promise<void>((resolve) => { started = resolve; });
    const { app, room, headers } = await setup({ adminPassword: "test-password", eventStore: {
      init: async () => {}, append: async (entry) => {
        if (entry.type === "admin.roomClosed") { started(); await new Promise<void>((resolve) => { release = resolve; }); }
      }
    } });
    const csrf = await app.fastify.inject("/api/admin/session");
    const csrfCookie = csrf.cookies[0]!;
    const login = await app.fastify.inject({ method: "POST", url: "/api/admin/session", cookies: { [csrfCookie.name]: csrfCookie.value }, headers: { "x-csrf-token": csrf.json().csrfToken }, payload: { password: "test-password" } });
    const adminCookie = login.cookies[0]!;
    const closing = app.fastify.inject({ method: "POST", url: `/api/admin/rooms/${room.code}/close`, cookies: { [csrfCookie.name]: csrfCookie.value, [adminCookie.name]: adminCookie.value }, headers: { "x-csrf-token": csrf.json().csrfToken }, payload: {} }).then((response) => response);
    await auditStarted;
    const waiting = app.fastify.inject({ method: "POST", url: `/api/rooms/${room.code}/bots`, headers, payload: { seatIndex: 1 } }).then((response) => response);
    release();
    expect((await closing).statusCode).toBe(200);
    expect((await waiting).statusCode).toBe(404);
    expect(app.diagnostics().rooms).toBe(0);
  });

  it("rejects a late discard after the room scheduler expires its turn", async () => {
    let now = Date.now();
    const { app, room, headers, connect } = await setup({ now: () => now, gameFactory: (seats, options) => {
      const game = createGame(seats, { ...options, dealerSeat: seats.find((seat) => !seat.isBot)!.seatIndex });
      for (const player of game.players) if (seats[player.seatIndex]?.isBot) player.hand = [];
      return game;
    } });
    const client = await connect();
    for (const seatIndex of [1, 2, 3]) await app.fastify.inject({ method: "POST", url: `/api/rooms/${room.code}/bots`, headers, payload: { seatIndex } });
    const initial = event<{ hand: { id: string }[]; seatIndex: number }>(client, "game.privateState");
    await action(client, "room.ready", { ready: true });
    const state = await initial;
    const advanced = event<{ currentSeat: number }>(client, "game.publicState", (value) => value.currentSeat !== state.seatIndex);
    now += 180_000;
    await advanced;
    expect(await action(client, "game.discard", { tileId: state.hand[0]!.id })).toMatchObject({ ok: false });
  }, 15_000);

  it("rejects malformed authentication and bounds guests, rooms and spectators", async () => {
    const { app, url, host, room, headers, connect, guest } = await setup({ limits: { maxSessions: 3, maxRooms: 1, maxSpectators: 1 } });
    const invalid = io(url, { transports: ["websocket"], reconnection: false, auth: { token: host.token, roomCode: room.code, spectator: "true" } });
    clients.push(invalid);
    const error = await event<Error & { data: { code: string } }>(invalid, "connect_error");
    expect(error.data.code).toBe("INVALID_INPUT");
    const observer = await guest();
    await connect(observer, true);
    await expect(connect(await guest(), true)).rejects.toThrow("觀戰人數");
    expect((await app.fastify.inject({ method: "POST", url: "/api/auth/guest", payload: {} })).statusCode).toBe(503);
    expect((await app.fastify.inject({ method: "POST", url: "/api/rooms", headers, payload: {} })).statusCode).toBe(503);
    expect(app.diagnostics()).toMatchObject({ rooms: 1, sessions: 3 });
  });

  it("revokes kicked and departed connections before subsequent operations", async () => {
    const { app, room, connect, guest } = await setup();
    const owner = await connect();
    const identity = await guest();
    const joined = await app.fastify.inject({ method: "POST", url: `/api/rooms/${room.code}/join`, headers: { authorization: `Bearer ${identity.token}` }, payload: {} });
    expect(joined.statusCode).toBe(200);
    const player = await connect(identity);
    const kicked = event(player, "disconnect");
    expect(await action(owner, "room.clearSeat", { seatIndex: 1 })).toEqual({ ok: true });
    await kicked;
    await expect(connect(identity)).rejects.toThrow("座位");
    const left = event(owner, "disconnect");
    expect(await action(owner, "room.leave")).toEqual({ ok: true });
    await left;
    const snapshot = (await app.fastify.inject(`/api/rooms/${room.code}`)).json<RoomSnapshot>();
    expect(snapshot.seats[0]?.connected).toBe(false);
    expect(snapshot.seats[1]?.playerId).toBeUndefined();
  });

  it("sends a replacement player private state only from their own hand", async () => {
    const { app, room, headers, connect, guest, url } = await setup({ gameFactory: (seats, options) => {
      const game = createGame(seats, { ...options, random: () => 0.42 });
      game.phase = "draw";
      return game;
    } });
    const owner = await connect();
    const join = async (identity: GuestAuthResponse) => {
      const response = await app.fastify.inject({ method: "POST", url: `/api/rooms/${room.code}/join`, headers: { authorization: `Bearer ${identity.token}` }, payload: {} });
      expect(response.statusCode).toBe(200);
    };
    const previous = await guest();
    await join(previous);
    const previousClient = await connect(previous);
    for (const seatIndex of [2, 3]) {
      expect((await app.fastify.inject({ method: "POST", url: `/api/rooms/${room.code}/bots`, headers, payload: { seatIndex } })).statusCode).toBe(200);
    }
    const oldHand = event<{ seatIndex: number }>(previousClient, "game.privateState");
    await action(owner, "room.ready", { ready: true });
    await action(previousClient, "room.ready", { ready: true });
    const { seatIndex } = await oldHand;
    expect(await action(owner, "room.clearSeat", { seatIndex })).toEqual({ ok: true });

    const next = await guest();
    await join(next);
    const replacement = io(url, { autoConnect: false, transports: ["websocket"], reconnection: false, auth: { token: next.token, roomCode: room.code } });
    clients.push(replacement);
    const privateEvents = vi.fn();
    replacement.on("game.privateState", privateEvents);
    replacement.on("game.actionRequired", privateEvents);
    const snapshot = event<RoomSnapshot>(replacement, "room.snapshot");
    replacement.connect();
    expect((await snapshot).game?.phase).toBe("draw");
    expect(await action(owner, "room.ready", { ready: true })).toEqual({ ok: true });
    expect(await action(replacement, "game.resync")).toEqual({ ok: true });
    expect(privateEvents).not.toHaveBeenCalled();

    const newHand = event<{ seatIndex: number }>(replacement, "game.privateState");
    expect(await action(replacement, "room.ready", { ready: true })).toEqual({ ok: true });
    expect((await newHand).seatIndex).toBe(seatIndex);
  }, 15_000);

  it("commits a discard once despite duplicate submission and failed event storage", async () => {
    const { app, room, headers, connect } = await setup({
      eventStore: { init: async () => {}, append: async () => { throw new Error("database offline"); } },
      gameFactory: (seats, options) => {
        const game = createGame(seats, { ...options, dealerSeat: seats.find((seat) => !seat.isBot)!.seatIndex });
        for (const player of game.players) if (seats[player.seatIndex]?.isBot) player.hand = [];
        return game;
      }
    });
    const client = await connect();
    for (const seatIndex of [1, 2, 3]) await app.fastify.inject({ method: "POST", url: `/api/rooms/${room.code}/bots`, headers, payload: { seatIndex } });
    const initial = event<{ hand: { id: string }[]; seatIndex: number }>(client, "game.privateState");
    await action(client, "room.ready", { ready: true });
    const state = await initial;
    const payload = { tileId: state.hand[0]!.id };
    const results = await Promise.all([action(client, "game.discard", payload), action(client, "game.discard", payload)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const snapshot = (await app.fastify.inject(`/api/rooms/${room.code}`)).json<RoomSnapshot>();
    expect(snapshot.game!.players[state.seatIndex]!.discards.filter((value) => value.id === payload.tileId)).toHaveLength(1);
    expect(app.diagnostics().lostEvents).toBeGreaterThan(0);
    expect(await action(client, "game.resync")).toEqual({ ok: true });
  }, 15_000);

  it("rejects malformed input, applies secure headers, and remains healthy", async () => {
    const { app, connect } = await setup();
    const bad = await app.fastify.inject({ method: "POST", url: "/api/auth/guest", payload: { name: 123 } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe("INVALID_INPUT");
    expect(bad.headers["cache-control"]).toBe("no-store");
    expect(bad.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    const big = await app.fastify.inject({ method: "POST", url: "/api/auth/guest", payload: { name: "x".repeat(20_000) } });
    expect(big.statusCode).toBe(413);
    const client = await connect();
    for (const [name, payload] of [["room.ready", null], ["room.ready", { ready: "yes" }], ["room.clearSeat", { seatIndex: 20 }], ["game.claim", { type: "win", tileIds: ["x", "x"] }], ["game.kong", {}]] as const) {
      expect(await action(client, name, payload)).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    }
    expect(await action(client, "game.resync")).toEqual({ ok: true });
    expect((await app.fastify.inject("/ready")).statusCode).toBe(200);
  });

  it("replaces old connections without marking the replacement offline", async () => {
    const { app, room, connect } = await setup();
    const old = await connect();
    const replaced = event(old, "connection.replaced");
    const current = await connect();
    await replaced;
    expect(old.connected).toBe(false);
    expect(await action(current, "room.ready", { ready: true })).toEqual({ ok: true });
    const snapshot = (await app.fastify.inject(`/api/rooms/${room.code}`)).json<RoomSnapshot>();
    expect(snapshot.seats[0]?.connected).toBe(true);
    expect(snapshot.seats[0]?.ready).toBe(true);
  });

  it("never sends opponents' concealed information to spectators on any delivery path", async () => {
    const { app, url, room, headers, connect, guest } = await setup({ gameFactory: (seats, options) => {
      const game = createGame(seats, options);
      const concealedTiles = [0, 1, 2, 3].map((copy) => ({ ...createTileFromKey("dragon:red", copy), id: `concealed-secret-${copy}` }));
      game.players[0]!.melds.push({ id: "test-concealed", type: "concealedKong", concealed: true, claimedTileId: concealedTiles[0]!.id, tiles: concealedTiles });
      return game;
    } });
    const player = await connect();
    const spectator = await connect(await guest(), true);
    let privateMessages = 0;
    spectator.on("game.privateState", () => privateMessages++);
    spectator.on("game.actionRequired", () => privateMessages++);
    for (const seatIndex of [1, 2, 3]) expect((await app.fastify.inject({ method: "POST", url: `/api/rooms/${room.code}/bots`, headers, payload: { seatIndex } })).statusCode).toBe(200);
    const started = event<RoomSnapshot>(spectator, "room.snapshot", (snapshot) => Boolean(snapshot.game));
    expect(await action(player, "room.ready", { ready: true })).toEqual({ ok: true });
    const snapshot = await started;
    for (const state of [snapshot, (await app.fastify.inject(`/api/rooms/${room.code}`)).json<RoomSnapshot>()]) {
      expect(JSON.stringify(state)).not.toContain("concealed-secret");
      for (const participant of state.game!.players) {
        expect(participant).not.toHaveProperty("hand");
        expect(participant).not.toHaveProperty("revealedHand");
        expect(participant).not.toHaveProperty("legalActions");
      }
    }
    const resynced = event<RoomSnapshot>(spectator, "room.snapshot");
    expect(await action(spectator, "game.resync")).toEqual({ ok: true });
    const resyncedState = await resynced;
    expect(JSON.stringify(resyncedState)).not.toContain("concealed-secret");
    for (const participant of resyncedState.game!.players) expect(participant).not.toHaveProperty("hand");
    expect(privateMessages).toBe(0);
    const lateGuest = await guest();
    const lateSpectator = io(url, { autoConnect: false, transports: ["websocket"], reconnection: false, auth: { token: lateGuest.token, roomCode: room.code, spectator: true } });
    clients.push(lateSpectator);
    const initialSnapshot = event<RoomSnapshot>(lateSpectator, "room.snapshot");
    lateSpectator.on("game.privateState", () => privateMessages++);
    lateSpectator.on("game.actionRequired", () => privateMessages++);
    lateSpectator.connect();
    const lateState = await initialSnapshot;
    expect(JSON.stringify(lateState)).not.toContain("concealed-secret");
    for (const participant of lateState.game!.players) expect(participant).not.toHaveProperty("revealedHand");
    expect(privateMessages).toBe(0);
    expect(await action(spectator, "game.discard", { tileId: "forged" })).toMatchObject({ ok: false });
  }, 15_000);

  it("requires CSRF for admin login and audit success before closing a room", async () => {
    const failing = { init: async () => {}, append: async () => { throw new Error("SECRET DATABASE ERROR"); } };
    const { app, room } = await setup({ adminPassword: "test-password", eventStore: failing });
    expect((await app.fastify.inject({ method: "POST", url: "/api/admin/session", payload: { password: "test-password" } })).statusCode).toBe(403);
    const csrf = await app.fastify.inject("/api/admin/session");
    const csrfCookie = csrf.cookies[0]!;
    const login = await app.fastify.inject({ method: "POST", url: "/api/admin/session", cookies: { [csrfCookie.name]: csrfCookie.value }, headers: { "x-csrf-token": csrf.json().csrfToken }, payload: { password: "test-password" } });
    expect(login.statusCode).toBe(200);
    const adminCookie = login.cookies[0]!;
    const close = await app.fastify.inject({ method: "POST", url: `/api/admin/rooms/${room.code}/close`, cookies: { [csrfCookie.name]: csrfCookie.value, [adminCookie.name]: adminCookie.value }, headers: { "x-csrf-token": csrf.json().csrfToken }, payload: {} });
    expect(close.statusCode).toBe(503);
    expect(close.body).not.toContain("SECRET");
    expect((await app.fastify.inject(`/api/rooms/${room.code}`)).statusCode).toBe(200);
    expect((await app.fastify.inject("/ready")).statusCode).toBe(503);
    expect(app.diagnostics().lostEvents).toBeGreaterThan(0);
  });

  it("rejects foreign origins, rate limits bursts, and forbids non-host seat management", async () => {
    const { app, connect, guest, room } = await setup();
    expect((await app.fastify.inject({ method: "POST", url: "/api/auth/guest", headers: { origin: "https://untrusted.invalid" }, payload: {} })).statusCode).toBe(403);
    const outsider = await guest();
    expect((await app.fastify.inject({ method: "POST", url: `/api/rooms/${room.code}/bots`, headers: { authorization: `Bearer ${outsider.token}` }, payload: { seatIndex: 1 } })).statusCode).toBe(403);
    const client = await connect();
    const replies = await Promise.all(Array.from({ length: 75 }, () => action(client, "game.resync")));
    expect(replies.some((reply) => !reply.ok && reply.error.code === "RATE_LIMITED")).toBe(true);
    expect(app.diagnostics().rooms).toBe(1);
  });

  it("rejects an untrusted WebSocket handshake and oversized messages", async () => {
    const { url, host, room, app, connect } = await setup();
    const foreign = io(url, { transports: ["websocket"], reconnection: false, extraHeaders: { Origin: "https://untrusted.invalid" }, auth: { token: host.token, roomCode: room.code } });
    clients.push(foreign);
    await new Promise<void>((resolve, reject) => { foreign.once("connect_error", () => resolve()); foreign.once("connect", () => reject(new Error("Foreign origin connected"))); });
    const client = await connect();
    const disconnected = event(client, "disconnect");
    client.emit("room.ready", { ready: true, oversized: "x".repeat(20_000) });
    await disconnected;
    expect((await app.fastify.inject("/health")).statusCode).toBe(200);
  });

  it("drains and closes an active server without leaving clients or rooms", async () => {
    const { app, connect } = await setup();
    const client = await connect();
    const notice = event<{ message: string }>(client, "server.maintenance");
    await app.close();
    expect((await notice).message).toContain("維護");
    expect(app.diagnostics()).toMatchObject({ rooms: 0, connections: 0, sessions: 0, queuedRooms: 0 });
  });

  it("expires idle sessions and empty rooms but keeps connected visitors alive", async () => {
    let time = Date.now();
    const { app, connect, guest, host, room } = await setup({ now: () => time, limits: { sessionIdleMs: 1000, roomIdleMs: 2000 } });
    const idle = await guest();
    const client = await connect();
    time += 1500; app.sweep();
    expect((await app.fastify.inject({ method: "PATCH", url: "/api/auth/guest", headers: { authorization: `Bearer ${idle.token}` }, payload: { name: "expired" } })).statusCode).toBe(401);
    expect((await app.fastify.inject({ method: "PATCH", url: "/api/auth/guest", headers: { authorization: `Bearer ${host.token}` }, payload: { name: "alive" } })).statusCode).toBe(200);
    client.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 30));
    time += 3000; app.sweep();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await app.fastify.inject(`/api/rooms/${room.code}`)).statusCode).toBe(404);
    expect(app.diagnostics().rooms).toBe(0);
  });
});
