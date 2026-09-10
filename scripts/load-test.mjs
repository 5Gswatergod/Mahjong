import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import os from "node:os";
import { writeFile } from "node:fs/promises";
import { io } from "socket.io-client";
import { createMahjongServer } from "../apps/server/dist/server.js";
import { MemoryEventStore } from "../apps/server/dist/event-store.js";
import { waitForSocketConnection } from "./socket-connection.mjs";

const durationMs = Number(process.env.LOAD_DURATION_MS ?? 1_800_000);
const cleanupWaitMs = Number(process.env.LOAD_CLEANUP_WAIT_MS ?? 35_000);
if (!Number.isInteger(cleanupWaitMs) || cleanupWaitMs < 1000 || cleanupWaitMs > 180_000) throw new Error("Invalid cleanup wait");
const externalUrl = process.env.LOAD_URL;
if (!Number.isFinite(durationMs) || durationMs < 1000 || durationMs > 3_600_000) throw new Error("Invalid load duration");
if (externalUrl && (process.env.LOAD_ISOLATED !== "1" || process.env.LOAD_ALLOW_ORIGIN !== new URL(externalUrl).origin || !process.env.LOAD_ADMIN_PASSWORD)) throw new Error("External load requires an isolated target, exact LOAD_ALLOW_ORIGIN and LOAD_ADMIN_PASSWORD");
const app = externalUrl ? undefined : await createMahjongServer({ logger: false, eventStore: new MemoryEventStore(), limits: { roomIdleMs: 5000, sessionIdleMs: 5000 }, maintenanceIntervalMs: 1000 });
const url = externalUrl ?? await app.fastify.listen({ host: "127.0.0.1", port: 0 });
const request = (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(10_000) });
let adminCookie = "", serverRuntime;
async function diagnostics() {
  if (app) return app.diagnostics();
  const response = await request(`${url}/api/admin/dashboard`, { headers: { cookie: adminCookie } });
  if (!response.ok) throw new Error(`Target diagnostics unavailable: ${response.status}`);
  const dashboard = await response.json();
  serverRuntime = dashboard.runtime;
  if (!serverRuntime || !Number.isFinite(serverRuntime.eventLoopP95Ms)) throw new Error("Target must provide server runtime metrics");
  return { sessions: serverRuntime.sessions, rooms: dashboard.totals.rooms, connections: serverRuntime.connections, queuedRooms: serverRuntime.queuedRooms, pendingEvents: serverRuntime.queuedEvents, lostEvents: serverRuntime.lostEvents };
}
if (externalUrl) {
  const csrfResponse = await request(`${url}/api/admin/session`);
  const csrf = await csrfResponse.json();
  adminCookie = csrfResponse.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  const login = await request(`${url}/api/admin/session`, { method: "POST", headers: { "content-type": "application/json", cookie: adminCookie, "x-csrf-token": csrf.csrfToken }, body: JSON.stringify({ password: process.env.LOAD_ADMIN_PASSWORD }) });
  if (!login.ok) throw new Error(`Target login failed: ${login.status}`);
  adminCookie += "; " + login.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  if (Object.values(await diagnostics()).some((value) => value !== 0)) throw new Error("Refusing to load a nonempty target");
}
const loop = monitorEventLoopDelay({ resolution: 20 });
const clients = [];
const latencies = [];
const samples = [];
const tables = new Map();
const handIds = new Set();
let actionErrors = 0, timeouts = 0, hiddenLeaks = 0, disconnects = 0, actions = 0, settling = false;
let abortReason, abortLoad;
const aborted = new Promise((resolve) => { abortLoad = resolve; });
const stopFor = (reason) => { abortReason ??= reason; abortLoad(); };
const http = async (path, token, body) => {
  const response = await request(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) });
  const result = await response.json();
  if (!response.ok) throw new Error(`${path}: ${JSON.stringify(result)}`);
  return result;
};
const guest = () => http("/api/auth/guest");
function connect(identity, code, spectator) {
  return new Promise((resolve, reject) => {
    const client = io(url, { transports: ["websocket"], ...(new URL(url).hostname === "localhost" ? { family: 4 } : {}), reconnection: false, auth: { token: identity.token, roomCode: code, spectator } });
    clients.push(client);
    let busy = false, timer;
    let needsReady = false;
    const readyTimer = setInterval(() => { if (needsReady && !spectator) send("room.ready", { ready: true }); }, 1500);
    const send = (name, payload) => {
      if (busy || !client.connected || settling) return;
      busy = true;
      const started = performance.now();
      const callback = (error, result) => {
        busy = false;
        if (settling) return;
        if (error) timeouts++;
        else {
          if (latencies.length < 200_000) latencies.push(performance.now() - started);
          if (!result?.ok) { actionErrors++; if (actionErrors <= 10) console.log(JSON.stringify({ rejected: name, result })); }
          actions++;
        }
      };
      if (payload === undefined) client.timeout(3000).emit(name, callback);
      else client.timeout(3000).emit(name, payload, callback);
    };
    const choose = (available) => {
      clearTimeout(timer);
      if (spectator || settling) return;
      const action = available.find((a) => a.type === "win") ?? available.find((a) => a.type === "pass") ?? available.find((a) => a.type === "discard");
      if (!action) return;
      timer = setTimeout(() => {
        if (action.type === "discard") send("game.discard", { tileId: action.tileId });
        else send("game.claim", { type: action.type, ...(action.tileIds ? { tileIds: action.tileIds } : {}) });
      }, 200);
    };
    const inspect = (state) => {
      if (!state) return;
      for (const player of state.players) if (player.hand || player.revealedHand || player.legalActions || player.melds.some((meld) => meld.concealed && (meld.claimedTileId || meld.tiles.some((tile) => tile.label !== "暗")))) hiddenLeaks++;
    };
    client.on("game.publicState", (state) => { inspect(state); tables.set(code, state.phase); handIds.add(state.handId); if (!["settled", "draw"].includes(state.phase)) needsReady = false; });
    client.on("room.snapshot", (snapshot) => {
      inspect(snapshot.game);
      tables.set(code, snapshot.game?.phase ?? "waiting");
      if (snapshot.game) handIds.add(snapshot.game.handId);
      const me = snapshot.seats.find((seat) => seat.playerId === identity.playerId);
      needsReady = !spectator && Boolean(me && !me.ready && snapshot.game && ["settled", "draw"].includes(snapshot.game.phase));
    });
    client.on("game.privateState", () => { if (spectator) hiddenLeaks++; });
    client.on("game.actionRequired", (available) => { if (spectator) hiddenLeaks++; else choose(available); });
    client.on("game.settlement", () => {
      if (spectator) return;
      needsReady = true;
      clearTimeout(timer);

    });
    const resync = setInterval(() => send("game.resync"), 10_000);
    client.on("disconnect", () => { clearTimeout(timer); clearInterval(resync); clearInterval(readyTimer); if (!settling) { disconnects++; if (externalUrl) stopFor("Unexpected target disconnect"); } });
    waitForSocketConnection(client).then(() => resolve({ client, send }), (error) => {
      clearTimeout(timer);
      clearInterval(resync);
      clearInterval(readyTimer);
      client.disconnect();
      reject(error);
    });
  });
}

try {
  for (let table = 0; table < 20; table++) {
    const host = await guest();
    const room = await http("/api/rooms", host.token, { mode: table % 2 ? "riichi" : "taiwan", config: { aiDifficulty: "expert", claimWindowMs: 3000, autoDiscardMs: 5000 } });
    const owner = await connect(host, room.code, false);
    const humanTable = table < 10;
    const players = [owner];
    if (!humanTable) for (let seatIndex = 1; seatIndex <= 3; seatIndex++) await http(`/api/rooms/${room.code}/bots`, host.token, { seatIndex });
    for (let index = 1; index < 5; index++) {
      const identity = await guest();
      const spectator = !humanTable || index === 4;
      if (!spectator) await http(`/api/rooms/${room.code}/join`, identity.token);
      const connected = await connect(identity, room.code, spectator);
      if (!spectator) players.push(connected);
    }
    for (const player of players) player.send("room.ready", { ready: true });
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  console.log(`Load started: 20 tables, ${clients.length} connections, 30 expert bots, ${durationMs / 60_000} minutes`);
  loop.enable();
  const started = Date.now();
  let sampling = false;
  const interval = setInterval(async () => {
    if (sampling) return;
    sampling = true;
    try {
      const state = await diagnostics();
      const rss = externalUrl ? serverRuntime.rssBytes : process.memoryUsage().rss;
      const sample = { elapsedSeconds: Math.round((Date.now() - started) / 1000), rss, heapUsed: externalUrl ? serverRuntime.heapUsedBytes : process.memoryUsage().heapUsed, ...state, activeGames: [...tables.values()].filter((phase) => ["playing", "claiming"].includes(phase)).length, handsStarted: handIds.size, actions, actionErrors, timeouts, hiddenLeaks, disconnects };
      samples.push(sample); console.log(JSON.stringify(sample));
      if (process.env.LOAD_MAX_RSS_MB && rss > Number(process.env.LOAD_MAX_RSS_MB) * 1024 ** 2) stopFor("Target exceeded the configured RSS budget");
      if (externalUrl && (timeouts > 10 || actionErrors > 10 || hiddenLeaks || state.lostEvents)) stopFor("Target safety threshold exceeded");
    } catch { stopFor("Target diagnostics failed"); }
    finally { sampling = false; }
  }, Math.min(externalUrl ? 10_000 : 60_000, durationMs));
  let deadline;
  await Promise.race([new Promise((resolve) => { deadline = setTimeout(resolve, durationMs); }), aborted]);
  clearTimeout(deadline);
  clearInterval(interval);
  loop.disable();
  settling = true;
  clients.forEach((client) => client.disconnect());
  await new Promise((resolve) => setTimeout(resolve, 6500));
  app?.sweep();
  await new Promise((resolve) => setTimeout(resolve, 50));
  let cleanup;
  try {
    cleanup = await diagnostics();
    const cleanupDeadline = Date.now() + cleanupWaitMs;
    while (externalUrl && Date.now() < cleanupDeadline && Object.entries(cleanup).some(([key, value]) => key !== "lostEvents" && value !== 0)) {
      await new Promise((resolve) => setTimeout(resolve, 1000)); cleanup = await diagnostics();
    }
  } catch { cleanup = null; abortReason ??= "Target unavailable during cleanup"; }
  latencies.sort((a, b) => a - b);
  const report = {
    timestamp: new Date().toISOString(), durationMs, actualDurationMs: Date.now() - started, target: externalUrl ? new URL(externalUrl).origin : "in-process", abortReason: abortReason ?? null, tables: 20, connections: 100, expertBots: 30,
    machine: { platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, totalMemory: os.totalmem(), node: process.version },
    actions, actionErrors, timeouts, hiddenLeaks, disconnects, handsStarted: handIds.size,
    latencyP95Ms: latencies[Math.floor(latencies.length * 0.95)] ?? null,
    eventLoopP95Ms: externalUrl ? serverRuntime?.eventLoopP95Ms ?? null : loop.percentile(95) / 1e6,
    cleanup, samples
  };
  report.passed = !abortReason && durationMs >= 1_800_000 && actions > 0 && handIds.size > 40 && report.latencyP95Ms <= 500 && report.eventLoopP95Ms <= 100 && !timeouts && !hiddenLeaks && !disconnects && !actionErrors && cleanup !== null && Object.values(cleanup).every((value) => value === 0);
  await writeFile(process.env.LOAD_REPORT ?? "docs/load-test-result.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  const report = { timestamp: new Date().toISOString(), durationMs, target: externalUrl ? new URL(externalUrl).origin : "in-process", passed: false, abortReason: error instanceof Error ? error.message : "Load setup failed", actions, actionErrors, timeouts, hiddenLeaks, disconnects, connectedClients: clients.filter((client) => client.connected).length };
  await writeFile(process.env.LOAD_REPORT ?? "docs/load-test-result.json", JSON.stringify(report, null, 2));
  console.error(JSON.stringify(report));
  process.exitCode = 1;
} finally {
  settling = true;
  clients.forEach((client) => client.disconnect());
  await app?.close();
}
