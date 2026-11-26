import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import proxyAddr from "@fastify/proxy-addr";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { existsSync } from "node:fs";
import { roomSnapshot, disposeRoom, type Room } from "./room-state.js";
import { registerHttpSecurity } from "./http-security.js";
import { AppError, RateLimiter, readLimits, type RuntimeLimits } from "./security.js";
import { GuestSessions, type GuestSession } from "./guest-sessions.js";
import { createRoomBroadcaster } from "./room-broadcast.js";
import { createSocketActions } from "./socket-actions.js";
import { BotWorkers } from "./bot-workers.js";
import { RoomQueue, EventWriter } from "./runtime.js";
import path from "node:path";
import process from "node:process";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { Server } from "socket.io";
import { nanoid } from "nanoid";
import { z } from "zod";
import {
  applyClaim,
  applyDeclareRiichi,
  applyDeclareTing,
  applyDiscard,
  applyKong,
  applySelfDrawWin,
  autoDiscardIfNeeded,
  autoTingDiscardIfNeeded,
  createGame,
  type CoreGame,
  getPrivateState,
  passExpiredClaimWindow,
  passExpiredTurn,
  seatDistance,
  toPublicGameState
} from "@taiwan-mahjong/game-core";
import {
  type AdminAuditEntry,
  DEFAULT_GAME_CONFIG,
  type ClientToServerEvents,
  type GameConfig,
  type GameMode,
  type LegalAction,
  type PlayerSeat,
  type RoomEntryResponse,
  type RoomSnapshot,
  type ServerToClientEvents,
  type SocketData,
  type Tile,
  winds
} from "@taiwan-mahjong/shared";
import {
  buildVisibleTileCounts,
  type BotDecisionContext,
  type BotVisiblePlayer
} from "./bot-policy.js";
import { ADMIN_COOKIE_NAME, AdminSessionManager, buildAdminDashboard, type AdminRoomSource } from "./admin.js";
import { MemoryEventStore, PgEventStore, type EventStore, resolveDatabaseConnection } from "./event-store.js";
import { resolveRoomEntryRole } from "./room-entry.js";
import { applySeatDrawResult, createSeatDrawResult } from "./seat-draw.js";
import { shouldIndexHtmlPath, staticCacheControl } from "./static-cache.js";

type InterServerEvents = Record<string, never>;

const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
export interface ServerOptions {
  /** Dependency injection for deterministic engine integration tests; no HTTP switch. */
  gameFactory?: typeof createGame;
  webOrigin?: string;
  staticDir?: string;
  adminPassword?: string;
  eventStore?: EventStore;
  now?: () => number;
  limits?: Partial<RuntimeLimits>;
  logger?: boolean;
  maintenanceIntervalMs?: number;
  trustProxy?: string[];
}

export async function createMahjongServer(options: ServerOptions = {}) {
  const clockNow = options.now ?? Date.now;
  const snapshotRoom = (room: Room) => roomSnapshot(room, clockNow());
  const limits = { ...readLimits(process.env), ...options.limits };
  const originUrl = new URL(options.webOrigin ?? process.env.WEB_ORIGIN ?? "http://localhost:5173");
  if (!["http:", "https:"].includes(originUrl.protocol)) throw new Error("WEB_ORIGIN must use HTTP or HTTPS");
  const webOrigin = originUrl.origin;
  const staticDir = options.staticDir ?? process.env.STATIC_DIR ?? path.resolve(currentDir, "../../web/dist");
  const serverStartedAt = clockNow();
  let closing = false;
  let checkingStore = false;
  let closePromise: Promise<void> | undefined;
  const roomQueue = new RoomQueue();
  const botWorkers = new BotWorkers();
  const limiter = new RateLimiter();
  const privateStates = new WeakMap<CoreGame, Map<number, ReturnType<typeof getPrivateState>>>();
  const activePlayers = new Map<string, string>();
  const trustedProxies = options.trustProxy ?? process.env.TRUSTED_PROXIES?.split(",").filter(Boolean);
  const trustProxy = trustedProxies?.length ? proxyAddr.compile(trustedProxies) : false;
  const fastify = Fastify({
    logger: options.logger === false ? false : { redact: ["req.headers.authorization", "req.headers.cookie", "res.headers.set-cookie"] },
    bodyLimit: 16_384,
    trustProxy
  });
  const io = new Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>(fastify.server, {
    maxHttpBufferSize: 16_384,
    connectTimeout: 10_000,
    cors: { origin: webOrigin, credentials: true },
    allowRequest(request, callback) {
      const originAllowed = request.headers.origin === undefined || request.headers.origin === webOrigin;
      const address = (trustProxy ? proxyAddr(request, trustProxy) : request.socket.remoteAddress) ?? "unknown";
      callback(null, !closing && originAllowed && io.engine.clientsCount < limits.maxConnections && limiter.take(`connect:${address}`, 300, 60_000, clockNow()));
    }
  });
  type MahjongSocket = Parameters<Parameters<typeof io.on>[1]>[0];

  const sessions = new GuestSessions(limits.maxSessions, limits.sessionIdleMs, clockNow);
  const rooms = new Map<string, Room>();
  const databaseConnection = options.eventStore ? undefined : resolveDatabaseConnection();
  const eventStore: EventStore = options.eventStore ?? (databaseConnection ? new PgEventStore(databaseConnection) : new MemoryEventStore(limits.maxMemoryEvents));
  const writer = new EventWriter(eventStore, limits.maxQueuedEvents);
  const adminSessions = new AdminSessionManager(options.adminPassword ?? process.env.ADMIN_PASSWORD);
  const recentAdminActions: AdminAuditEntry[] = [];
  const { broadcastRoom, broadcastGame, emitFullState } = createRoomBroadcaster({
    clients: roomClients, socketById: (id) => io.sockets.sockets.get(id), snapshot: snapshotRoom,
    privateState: privateStateFor, seatIndex: requirePlayerSeatIndex
  });

  await eventStore.init();
  const eventLoop = monitorEventLoopDelay({ resolution: 20 });
  eventLoop.enable();
  await fastify.register(cookie, { secret: nanoid(48) });
  await fastify.register(cors, { origin: webOrigin, credentials: true });

  registerHttpSecurity(fastify, { staticDir, webOrigin, clockNow, isClosing: () => closing, roomQueue, limiter, writer, eventStore });

  const roomConfigSchema = z
    .object({
      basePoints: z.number().int().min(0).max(100_000).optional(),
      pointPerTai: z.number().int().min(0).max(10_000).optional(),
      initialCoins: z.number().int().min(1_000).max(100_000).optional(),
      aiDifficulty: z.enum(["novice", "beginner", "dreamer", "expert"]).optional(),
      disconnectGraceMs: z.number().int().min(10_000).max(300_000).optional(),
      claimWindowMs: z.number().int().min(3_000).max(30_000).optional(),
      autoDiscardMs: z.number().int().min(5_000).max(120_000).optional(),
      latencyGraceMs: z.number().int().min(0).max(5_000).optional()
    })
    .partial();

  fastify.get("/health", async () => ({
    ok: true,
    uptime: process.uptime(),
    rooms: rooms.size,
    persistence: databaseConnection ? "postgres" : "memory"
  }));

  fastify.get("/api/time", async () => ({
    serverTime: clockNow()
  }));

  fastify.get("/api/admin/session", async (request, reply) => {
    const csrfToken = nanoid(32);
    reply.setCookie("mahjong_csrf", csrfToken, { path: "/", httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", signed: true });
    const expiresAt = adminSessions.getExpiresAt(request.cookies[ADMIN_COOKIE_NAME]);
    return {
      configured: adminSessions.configured,
      authenticated: typeof expiresAt === "number",
      csrfToken,
      ...(typeof expiresAt === "number" ? { expiresAt } : {})
    };
  });

  fastify.post("/api/admin/session", async (request, reply) => {
    const body = z.object({ password: z.string().min(1).max(256) }).parse(request.body ?? {});
    const result = adminSessions.login(body.password, request.ip);

    if (result.status === "unconfigured") {
      return reply.code(503).send({ code: "ADMIN_NOT_CONFIGURED", message: "管理員後台尚未設定密碼。" });
    }
    if (result.status === "rateLimited") {
      reply.header("Retry-After", result.retryAfterSeconds);
      return reply.code(429).send({ code: "ADMIN_LOGIN_RATE_LIMITED", message: "登入失敗次數過多，請稍後再試。" });
    }
    if (result.status === "invalid") {
      return reply.code(401).send({ code: "INVALID_ADMIN_PASSWORD", message: "管理員密碼不正確。" });
    }

    reply.setCookie(ADMIN_COOKIE_NAME, result.token, {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      maxAge: Math.floor((result.expiresAt - clockNow()) / 1000)
    });
    return {
      configured: true,
      authenticated: true,
      expiresAt: result.expiresAt
    };
  });

  fastify.delete("/api/admin/session", async (request, reply) => {
    adminSessions.logout(request.cookies[ADMIN_COOKIE_NAME]);
    reply.clearCookie(ADMIN_COOKIE_NAME, { path: "/" });
    return { configured: adminSessions.configured, authenticated: false };
  });

  fastify.get("/api/admin/dashboard", async (request, reply) => {
    if (!adminSessions.getExpiresAt(request.cookies[ADMIN_COOKIE_NAME])) {
      return reply.code(401).send({ code: "AUTH_EXPIRED", message: "管理員登入已過期。" });
    }

    return {
      ...buildAdminDashboard({
        rooms: [...rooms.values()].map(toAdminRoomSource),
        recentActions: recentAdminActions,
        startedAt: serverStartedAt,
        persistence: databaseConnection ? "postgres" : "memory"
      }), runtime: { sessions: sessions.size, connections: io.sockets.sockets.size, rateLimitKeys: limiter.size, rejectedRequests: limiter.rejected, queuedEvents: writer.pending, lostEvents: writer.lost, writeFailures: writer.failures, degraded: writer.degraded || eventStore.isHealthy?.() === false,
        queuedRooms: roomQueue.size, eventLoopP95Ms: eventLoop.percentile(95) / 1e6, rssBytes: process.memoryUsage().rss, heapUsedBytes: process.memoryUsage().heapUsed }
    };
  });

  fastify.post("/api/admin/rooms/:code/close", async (request, reply) => {
    if (!adminSessions.getExpiresAt(request.cookies[ADMIN_COOKIE_NAME])) {
      return reply.code(401).send({ code: "AUTH_EXPIRED", message: "管理員登入已過期。" });
    }

    const params = z.object({ code: z.string().trim().min(4).max(8) }).parse(request.params);
    const body = z.object({ reason: z.string().trim().max(120).optional() }).parse(request.body ?? {});
    const roomCode = params.code.toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) {
      return reply.code(404).send({ code: "NOT_FOUND", message: "房間不存在或已關閉。" });
    }

    const createdAt = clockNow();
    if (!await writer.enqueue({ id: `event_${nanoid(16)}`, roomCode: room.code, type: "admin.roomClosed", payload: { reason: body.reason ?? null }, createdAt: clockNow() })) throw new AppError("AUDIT_UNAVAILABLE", "稽核紀錄暫時無法寫入，房間尚未關閉。", 503);
    disposeRoom(room);
    rooms.delete(room.code);
    disconnectRoomClients(room.code, body.reason);
    recentAdminActions.unshift({
      id: `admin_action_${nanoid(10)}`,
      action: "room.closed",
      roomCode: room.code,
      ...(body.reason ? { reason: body.reason } : {}),
      createdAt
    });
    recentAdminActions.splice(30);

    return { ok: true, roomCode: room.code };
  });

  fastify.post("/api/auth/guest", async (request) => {
    const body = z.object({ name: z.string().trim().min(1).max(20).optional() }).parse(request.body ?? {});
    return sessions.create(body.name);
  });

  fastify.patch("/api/auth/guest", async (request, reply) => {
    const session = authenticateRequest(request.headers.authorization);
    if (!session) {
      return reply.code(401).send({ code: "AUTH_EXPIRED", message: "登入已過期，請重新進入。" });
    }

    const body = z.object({ name: z.string().trim().min(1).max(20) }).parse(request.body ?? {});
    session.name = body.name;

    for (const room of rooms.values()) {
      await roomQueue.run(room.code, async () => {
        if (rooms.get(room.code) !== room) return;
        const seat = room.seats.find((candidate) => candidate.playerId === session.playerId);
        if (!seat || seat.isBot) {
          return;
        }

        seat.name = session.name;
        if (room.game?.players[seat.seatIndex]) {
          room.game.players[seat.seatIndex]!.name = session.name;
        }
        room.updatedAt = clockNow();
        await persist(room.code, "player.renamed", { playerId: session.playerId, name: session.name });
        broadcastRoom(room);
      });
    }

    return { playerId: session.playerId, name: session.name, token: session.token };
  });

  fastify.post("/api/rooms", async (request, reply) => {
    const session = authenticateRequest(request.headers.authorization);
    if (!session) {
      return reply.code(401).send({ code: "AUTH_EXPIRED", message: "登入已過期，請重新進入。" });
    }

    const body = z
      .object({
        mode: z.enum(["taiwan", "riichi"]).default("taiwan"),
        config: roomConfigSchema.optional()
      })
      .parse(request.body ?? {});
    if (rooms.size >= limits.maxRooms) throw new AppError("CAPACITY", "房間數量已達上限，請稍後再試。", 503);
    if ([...rooms.values()].filter((room) => room.hostPlayerId === session.playerId).length >= 3) throw new AppError("ROOM_LIMIT", "每位訪客最多同時建立三個房間。", 429);
    const room = createRoom(session, body.mode, stripUndefinedConfig(body.config));
    rooms.set(room.code, room);
    await persist(room.code, "room.created", { hostPlayerId: session.playerId, mode: room.mode, config: room.config });
    return snapshotRoom(room);
  });

  fastify.post("/api/rooms/:code/bots", async (request, reply) => {
    const session = authenticateRequest(request.headers.authorization);
    if (!session) {
      return reply.code(401).send({ code: "AUTH_EXPIRED", message: "登入已過期，請重新進入。" });
    }
    const params = z.object({ code: z.string().trim().min(4).max(8) }).parse(request.params);
    const body = z.object({ seatIndex: z.number().int().min(0).max(3) }).parse(request.body ?? {});
    const room = rooms.get(params.code.toUpperCase());
    if (!room) {
      return reply.code(404).send({ code: "NOT_FOUND", message: "房間不存在或已失效，請重新建立房間。" });
    }
    addBotToRoom(room, session.playerId, body.seatIndex);
    await persist(room.code, "room.botAdded", { seatIndex: body.seatIndex });
    maybeStartHand(room);
    broadcastRoom(room);
    scheduleBot(room);
    return snapshotRoom(room);
  });

  fastify.post("/api/rooms/:code/join", async (request, reply) => {
    const session = authenticateRequest(request.headers.authorization);
    if (!session) {
      return reply.code(401).send({ code: "AUTH_EXPIRED", message: "登入已過期，請重新進入。" });
    }
    const params = z.object({ code: z.string().trim().min(4).max(8) }).parse(request.params);
    const room = rooms.get(params.code.toUpperCase());
    if (!room) {
      return reply.code(404).send({ code: "NOT_FOUND", message: "房間不存在或已失效，請重新建立房間。" });
    }
    const existing = room.seats.find((seat) => seat.playerId === session.playerId);
    const full = room.seats.every((seat) => seat.playerId);
    if (!existing && full) {
      return reply.code(409).send({ code: "ROOM_FULL", message: "Room is full." });
    }

    joinRoom(room, session);
    await persist(room.code, "room.joined", { playerId: session.playerId });
    broadcastRoom(room);
    return snapshotRoom(room);
  });

  fastify.post("/api/rooms/:code/enter", async (request, reply) => {
    const session = authenticateRequest(request.headers.authorization);
    if (!session) {
      return reply.code(401).send({ code: "AUTH_EXPIRED", message: "登入已過期，請重新進入。" });
    }
    const params = z.object({ code: z.string().trim().min(4).max(8) }).parse(request.params);
    const room = rooms.get(params.code.toUpperCase());
    if (!room) {
      return reply.code(404).send({ code: "NOT_FOUND", message: "房間不存在或已失效，請重新建立房間。" });
    }

    const role = resolveRoomEntryRole(
      { seats: room.seats, seatDrawActive: Boolean(room.seatDraw) },
      session.playerId
    );
    if (role === "player") {
      const alreadySeated = room.seats.some((seat) => seat.playerId === session.playerId);
      joinRoom(room, session);
      if (!alreadySeated) {
        await persist(room.code, "room.joined", { playerId: session.playerId, source: "roomLink" });
        broadcastRoom(room);
      }
    }

    const response: RoomEntryResponse = { role, room: snapshotRoom(room) };
    return response;
  });

  fastify.get("/api/rooms/:code", async (request, reply) => {
    const params = z.object({ code: z.string().trim().min(4).max(8) }).parse(request.params);
    const room = rooms.get(params.code.toUpperCase());
    if (!room) {
      return reply.code(404).send({ code: "NOT_FOUND", message: "房間不存在或已失效，請重新建立房間。" });
    }
    return snapshotRoom(room);
  });

  if (existsSync(path.join(staticDir, "index.html"))) {
    await fastify.register(fastifyStatic, {
      root: staticDir,
      prefix: "/",
      cacheControl: false,
      setHeaders(response, filePath) {
        response.header("Cache-Control", staticCacheControl(filePath));
      }
    });

    fastify.setNotFoundHandler((request, reply) => {
      const requestPath = request.url.split("?")[0] ?? "/";
      if (requestPath === "/api" || requestPath.startsWith("/api/") || requestPath.startsWith("/socket.io")) {
        return reply.code(404).send({ code: "NOT_FOUND", message: "找不到此資源。" });
      }

      if (request.headers.accept?.includes("text/html")) {
        if (!shouldIndexHtmlPath(requestPath)) {
          reply.header("X-Robots-Tag", "noindex, nofollow");
        }
        return reply.sendFile("index.html");
      }

      return reply.code(404).send({ code: "NOT_FOUND", message: "找不到此資源。" });
    });
  }

  io.use((socket, next) => {
    const auth = z.object({ token: z.string().regex(/^guest_[A-Za-z0-9_-]{32}$/), roomCode: z.string().trim().min(4).max(8), spectator: z.boolean().optional() }).strict().safeParse(socket.handshake.auth);
    if (!auth.success) {
      next(Object.assign(new Error("連線資料格式不正確，請重新進入。"), { data: { code: "INVALID_INPUT" } }));
      return;
    }
    const { token, spectator } = auth.data;
    const roomCode = auth.data.roomCode.toUpperCase();
    const session = authenticateRequest(`Bearer ${token}`);
    const room = rooms.get(roomCode);
    if (!session || !room) {
      next(Object.assign(new Error(!session ? "登入已過期，請重新進入。" : "房間不存在或已失效，請重新建立房間。"), { data: { code: !session ? "AUTH_EXPIRED" : "ROOM_NOT_FOUND" } }));
      return;
    }
    socket.data.playerId = session.playerId;
    socket.data.roomCode = room.code;
    if (spectator) {
      if (roomClients(room.code).filter((client) => client.data.role === "spectator").length >= limits.maxSpectators) { next(Object.assign(new Error("觀戰人數已達上限。"), { data: { code: "CAPACITY" } })); return; }
      socket.data.role = "spectator";
      next();
      return;
    }
    const seat = room.seats.find((candidate) => candidate.playerId === session.playerId);
    if (!seat) {
      next(Object.assign(new Error("您已不在此房間座位。"), { data: { code: "NOT_SEATED" } }));
      return;
    }
    socket.data.role = "player";
    socket.data.seatIndex = seat.seatIndex;
    next();
  });

  io.on("connection", (socket) => {
    const sessionToken = socket.handshake.auth.token as string;
    sessions.retain(sessionToken);
    socket.once("disconnect", () => sessions.release(sessionToken));
    const foundRoom = rooms.get(socket.data.roomCode);
    if (!foundRoom) {
      socket.disconnect(true);
      return;
    }
    const room = foundRoom;

    socket.join(room.code);
    room.lastHumanAt = clockNow();
    if (socket.data.role === "player") {
      const key = `${room.code}:${socket.data.playerId}`;
      const previousId = activePlayers.get(key);
      activePlayers.set(key, socket.id);
      if (previousId && previousId !== socket.id) {
        const previous = io.sockets.sockets.get(previousId);
        previous?.emit("connection.replaced", { message: "此玩家已在另一個分頁連線，本分頁已停止操作。" });
        previous?.disconnect(true);
      }
    }
    background(room, () => {
      if (!socket.connected || !socket.rooms.has(room.code)) return;
      if (socket.data.role === "player") {
        const seatIndex = requirePlayerSeatIndex(socket);
        clearDisconnectTimer(room, socket.data.playerId);
        setConnected(room, socket.data.playerId, true);
        socket.emit("connection.recovered", { role: "player", roomCode: room.code, seatIndex });
        emitFullState(room, socket.id);
        broadcastRoom(room);
      } else {
        socket.emit("connection.recovered", { role: "spectator", roomCode: room.code });
        emitFullState(room, socket.id);
      }

    });

    const onAction = createSocketActions(socket, {
      room, roomQueue, clockNow, limiter,
      validate() {
        if (closing || !socket.connected || !socket.rooms.has(room.code) || rooms.get(room.code) !== room) throw new AppError("ROOM_NOT_FOUND", "房間已失效或您已離開。", 403);
        if (!authenticateRequest(`Bearer ${socket.handshake.auth.token as string}`)) throw new AppError("AUTH_EXPIRED", "登入已過期，請重新進入。", 401);
        if (socket.data.role === "player") requirePlayerSeatIndex(socket);
      }
    });

    onAction("room.ready", async ({ ready }) => {
      await handleSocketAction(socket, async () => {
        requirePlayerSeatIndex(socket);
        const currentRoom = requireRoom(socket.data.roomCode);
        if (currentRoom.seatDraw) {
          throw new AppError("ACTION_REJECTED", "正在抓位，請稍候。");
        }
        if (currentRoom.game && !["settled", "draw"].includes(currentRoom.game.phase)) {
          throw new AppError("ACTION_REJECTED", "對局中不能變更準備狀態。");
        }
        const seat = requireSeat(currentRoom, socket.data.playerId);
        seat.ready = ready;
        currentRoom.updatedAt = clockNow();
        await persist(currentRoom.code, "room.ready", { playerId: socket.data.playerId, ready });
        maybeStartHand(currentRoom);
        broadcastRoom(currentRoom);
        scheduleBot(currentRoom);
      });
    });

    onAction("room.addBot", async ({ seatIndex }) => {
      await handleSocketAction(socket, async () => {
        requirePlayerSeatIndex(socket);
        const currentRoom = requireRoom(socket.data.roomCode);
        addBotToRoom(currentRoom, socket.data.playerId, seatIndex);
        await persist(currentRoom.code, "room.botAdded", { seatIndex });
        maybeStartHand(currentRoom);
        broadcastRoom(currentRoom);
        scheduleBot(currentRoom);
      });
    });

    onAction("room.clearSeat", async ({ seatIndex }) => {
      await handleSocketAction(socket, async () => {
        requirePlayerSeatIndex(socket);
        const currentRoom = requireRoom(socket.data.roomCode);
        const clearedPlayerId = currentRoom.seats[seatIndex]?.playerId;
        clearSeatInRoom(currentRoom, socket.data.playerId, seatIndex);
        if (clearedPlayerId) {
          detachPlayerSockets(currentRoom, clearedPlayerId, "座位已由房主釋出。");
        }
        await persist(currentRoom.code, "room.seatCleared", { seatIndex, clearedPlayerId });
        broadcastRoom(currentRoom);
      });
    });

    onAction("room.leave", async () => {
      await handleSocketAction(socket, async () => {
        const currentRoom = requireRoom(socket.data.roomCode);
        if (socket.data.role === "spectator") {
          socket.leave(currentRoom.code);
          setImmediate(() => socket.disconnect(true));
          return;
        }
        const seatIndex = requirePlayerSeatIndex(socket);
        const seat = requireSeat(currentRoom, socket.data.playerId);
        seat.ready = false;
        seat.connected = false;
        if (currentRoom.game) {
          currentRoom.game.players[seatIndex]!.connected = false;
        }
        await persist(currentRoom.code, "room.left", { playerId: socket.data.playerId });
        broadcastRoom(currentRoom);
        socket.leave(currentRoom.code);
        setImmediate(() => socket.disconnect(true));
      });
    });

    onAction("game.discard", async ({ tileId }) => {
      await handleGameAction(socket, "game.discard", () => {
        const currentRoom = requireRoom(socket.data.roomCode);
        applyDiscard(requireGame(currentRoom), requirePlayerSeatIndex(socket), tileId);
        afterGameMutation(currentRoom);
      });
    });

    onAction("game.claim", async ({ type, tileIds }) => {
      await handleGameAction(socket, "game.claim", () => {
        const currentRoom = requireRoom(socket.data.roomCode);
        const currentGame = requireGame(currentRoom);
        const seatIndex = requirePlayerSeatIndex(socket);
        if (type === "win" && currentGame.phase === "playing") {
          applySelfDrawWin(currentGame, seatIndex);
        } else {
          applyClaim(currentGame, seatIndex, type, tileIds ?? []);
        }
        afterGameMutation(currentRoom);
      });
    });

    onAction("game.kong", async ({ tileIds, meldId }) => {
      await handleGameAction(socket, "game.kong", () => {
        const currentRoom = requireRoom(socket.data.roomCode);
        applyKong(requireGame(currentRoom), requirePlayerSeatIndex(socket), tileIds, meldId);
        afterGameMutation(currentRoom);
      });
    });

    onAction("game.declareTing", async () => {
      await handleGameAction(socket, "game.declareTing", () => {
        const currentRoom = requireRoom(socket.data.roomCode);
        applyDeclareTing(requireGame(currentRoom), requirePlayerSeatIndex(socket));
        afterGameMutation(currentRoom);
      });
    });

    onAction("game.declareRiichi", async () => {
      await handleGameAction(socket, "game.declareRiichi", () => {
        const currentRoom = requireRoom(socket.data.roomCode);
        applyDeclareRiichi(requireGame(currentRoom), requirePlayerSeatIndex(socket));
        afterGameMutation(currentRoom);
      });
    });

    onAction("game.resync", () => {
      emitFullState(room, socket.id);
    });

    socket.on("disconnect", () => {
      const currentRoom = rooms.get(socket.data.roomCode);
      const key = `${socket.data.roomCode}:${socket.data.playerId}`;
      if (socket.data.role !== "player" || activePlayers.get(key) !== socket.id) return;
      activePlayers.delete(key);
      if (!currentRoom || closing) return;
      background(currentRoom, () => {
        if (activePlayers.has(key)) return;
        currentRoom.lastHumanAt = clockNow();
        const seat = currentRoom.seats.find((candidate) => candidate.playerId === socket.data.playerId);
        if (!seat) return;
        setConnected(currentRoom, socket.data.playerId, false);
        clearDisconnectTimer(currentRoom, socket.data.playerId);
        currentRoom.disconnectTimers.set(socket.data.playerId, setTimeout(() => background(currentRoom, () => {
          currentRoom.disconnectTimers.delete(socket.data.playerId);
          const lateSeat = currentRoom.seats.find((candidate) => candidate.playerId === socket.data.playerId);
          if (lateSeat && !lateSeat.connected && currentRoom.game) {
            autoDiscardIfNeeded(currentRoom.game, lateSeat.seatIndex);
            afterGameMutation(currentRoom);
          }
        }), currentRoom.config.disconnectGraceMs));
        broadcastRoom(currentRoom);
      });
    });
  });

  const tickTimer = setInterval(() => {
    for (const room of rooms.values()) {
      if (!room.game || (room.game.phase !== "claiming" && room.game.phase !== "playing")) {
        continue;
      }
      background(room, () => {
        if (!room.game) return;
        const before = room.game.updatedAt;
        passExpiredClaimWindow(room.game, clockNow());
        passExpiredTurn(room.game, clockNow());
        if (room.game.updatedAt !== before) {
          afterGameMutation(room);
        }
      });
    }
  }, 1000).unref();

  const maintenanceTimer = setInterval(sweep, options.maintenanceIntervalMs ?? 30_000);
  maintenanceTimer.unref();
  function close(): Promise<void> { return closePromise ??= closeInternal(); }
  async function closeInternal() {
    closing = true;
    eventLoop.disable();
    clearInterval(tickTimer);
    clearInterval(maintenanceTimer);
    io.emit("server.maintenance", { message: "伺服器維護中，請稍後重新進入。原房間將不會保留。" });
    for (const room of rooms.values()) disposeRoom(room);
    await botWorkers.close();
    await roomQueue.drain();
    await writer.close();
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await fastify.close();
    await eventStore.close?.();
    rooms.clear(); sessions.clear(); activePlayers.clear();
  }
  return { fastify, io, close, sweep, diagnostics: () => ({ sessions: sessions.size, rooms: rooms.size, connections: io.sockets.sockets.size, queuedRooms: roomQueue.size, pendingEvents: writer.pending, lostEvents: writer.lost }) };

  function privateStateFor(game: CoreGame, seatIndex: number): ReturnType<typeof getPrivateState> {
    let states = privateStates.get(game);
    if (!states) { states = new Map(); privateStates.set(game, states); }
    let state = states.get(seatIndex);
    if (!state) { state = getPrivateState(game, seatIndex); states.set(seatIndex, state); }
    return state;
  }
  function roomClients(code: string): MahjongSocket[] {
    return [...(io.sockets.adapter.rooms.get(code) ?? [])].flatMap((id) => {
      const socket = io.sockets.sockets.get(id);
      return socket ? [socket] : [];
    });
  }
  function sweep(): void {
    if (!closing && !checkingStore && eventStore.checkHealth) {
      checkingStore = true;
      void eventStore.checkHealth().catch(() => { }).finally(() => { checkingStore = false; });
    }
    const time = clockNow();
    limiter.sweep(time);
    adminSessions.sweep(time);
    for (const socket of io.sockets.sockets.values()) {
      const session = sessions.get(socket.handshake.auth.token as string);
      if (session) session.lastActiveAt = time;
      const room = rooms.get(socket.data.roomCode);
      if (room) room.lastHumanAt = time;
    }
    sessions.sweep(time);
    for (const room of rooms.values()) {
      if (time - room.lastHumanAt < limits.roomIdleMs) continue;
      background(room, () => {
        if (roomClients(room.code).length || clockNow() - room.lastHumanAt < limits.roomIdleMs) return;
        disposeRoom(room); rooms.delete(room.code);
      });
    }
  }
  function background(room: Room, action: () => void | Promise<void>): void {
    if (closing) return;
    void roomQueue.run(room.code, () => {
      if (closing || rooms.get(room.code) !== room) return;
      return action();
    }).catch((error: unknown) => fastify.log.error({ err: error }, "Room background action failed"));
  }


  function createRoom(session: GuestSession, mode: GameMode, configOverrides: Partial<GameConfig> = {}): Room {
    const code = createRoomCode();
    const now = clockNow();
    const config = resolveRoomConfig(mode, configOverrides);
    return {
      code,
      mode,
      config,
      hostPlayerId: session.playerId,
      seats: [
        {
          seatIndex: 0,
          wind: "east",
          playerId: session.playerId,
          name: session.name,
          coins: config.initialCoins,
          ready: false,
          connected: false
        },
        ...winds.slice(1).map((wind, offset) => ({
          seatIndex: offset + 1,
          wind,
          coins: config.initialCoins,
          ready: false,
          connected: false
        }))
      ],
      createdAt: now,
      updatedAt: now,
      lastHumanAt: clockNow(),
      disconnectTimers: new Map()
    };
  }

  function resolveRoomConfig(mode: GameMode, overrides: Partial<GameConfig>): GameConfig {
    return {
      ...DEFAULT_GAME_CONFIG,
      initialCoins: mode === "riichi" ? 25_000 : DEFAULT_GAME_CONFIG.initialCoins,
      ...overrides
    };
  }

  function stripUndefinedConfig(
    config: Partial<Record<keyof GameConfig, GameConfig[keyof GameConfig] | undefined>> | undefined
  ): Partial<GameConfig> {
    return Object.fromEntries(Object.entries(config ?? {}).filter(([, value]) => value !== undefined)) as Partial<GameConfig>;
  }

  function joinRoom(room: Room, session: GuestSession): PlayerSeat {
    const existing = room.seats.find((seat) => seat.playerId === session.playerId);
    if (existing) {
      return existing;
    }
    if (room.seatDraw) {
      throw new AppError("ACTION_REJECTED", "抓位中不能加入房間。");
    }
    const seat = room.seats.find((candidate) => !candidate.playerId);
    if (!seat) {
      throw new AppError("ROOM_FULL", "房間已滿，可改以觀戰方式加入。", 409);
    }
    seat.playerId = session.playerId;
    seat.name = session.name;
    seat.coins = room.config.initialCoins;
    seat.ready = false;
    seat.connected = false;
    room.updatedAt = clockNow();
    return seat;
  }

  function addBotToRoom(room: Room, requesterPlayerId: string, seatIndex: number): PlayerSeat {
    if (requesterPlayerId !== room.hostPlayerId) {
      throw new AppError("FORBIDDEN", "只有房主可以補 AI。", 403);
    }
    if (room.seatDraw) {
      throw new AppError("ACTION_REJECTED", "抓位中不能補 AI。");
    }
    if (room.game && room.game.phase !== "settled" && room.game.phase !== "draw") {
      throw new AppError("GAME_IN_PROGRESS", "只能在未開局或局末補 AI。", 409);
    }
    const seat = room.seats[seatIndex];
    if (!seat) {
      throw new AppError("INVALID_SEAT", "座位不存在。", 400);
    }
    if (seat.playerId) {
      throw new AppError("SEAT_OCCUPIED", "此座位已有人，請選擇其他座位。", 409);
    }
    seat.playerId = `bot_${nanoid(10)}`;
    seat.name = `電腦 ${seatIndex + 1}`;
    seat.isBot = true;
    seat.ready = true;
    seat.connected = true;
    seat.coins = room.config.initialCoins;
    room.updatedAt = clockNow();
    return seat;
  }

  function clearSeatInRoom(room: Room, requesterPlayerId: string, seatIndex: number): PlayerSeat {
    if (requesterPlayerId !== room.hostPlayerId) {
      throw new AppError("FORBIDDEN", "只有房主可以換人。", 403);
    }
    if (room.seatDraw) {
      throw new AppError("ACTION_REJECTED", "抓位中不能換人。");
    }
    if (room.game && room.game.phase !== "settled" && room.game.phase !== "draw") {
      throw new AppError("ACTION_REJECTED", "只能在未開局或局末換人。");
    }
    const seat = room.seats[seatIndex];
    if (!seat) {
      throw new AppError("INVALID_SEAT", "座位不存在。", 400);
    }
    if (seat.playerId === room.hostPlayerId) {
      throw new AppError("ACTION_REJECTED", "房主座位不能由換人功能釋出。");
    }

    delete seat.playerId;
    delete seat.name;
    delete seat.isBot;
    seat.ready = false;
    seat.connected = false;
    seat.coins = room.config.initialCoins;
    room.updatedAt = clockNow();
    return seat;
  }

  function detachPlayerSockets(room: Room, playerId: string, message: string): void {
    for (const client of roomClients(room.code)) {
      if (client.data.roomCode !== room.code || client.data.role !== "player" || client.data.playerId !== playerId) {
        continue;
      }
      client.emit("game.error", { message });
      client.leave(room.code);
      client.disconnect(true);
    }
  }

  function maybeStartHand(room: Room): void {
    const full = room.seats.every((seat) => seat.playerId);
    const allReady = room.seats.every((seat) => seat.ready || seat.isBot);
    if (!full || !allReady) {
      return;
    }
    if (room.seatDraw) {
      return;
    }
    if (room.game && room.game.phase !== "settled" && room.game.phase !== "draw") {
      return;
    }

    if (!room.game) {
      startSeatDraw(room);
      return;
    }

    startHand(room);
  }

  function startSeatDraw(room: Room): void {
    if (closing || rooms.get(room.code) !== room) return;
    const now = clockNow();
    const draw = createSeatDrawResult(room.seats, { id: `seatdraw_${nanoid(10)}`, now });
    room.seatDraw = draw;
    room.updatedAt = now;
    void persist(room.code, "room.seatDrawStarted", draw);

    room.seatDrawTimer = setTimeout(() => background(room, () => {
      delete room.seatDrawTimer;
      finishSeatDraw(room);
    }), Math.max(0, draw.completeAt - now));
    room.seatDrawTimer.unref();
  }

  function finishSeatDraw(room: Room): void {
    if (!room.seatDraw || room.game) {
      return;
    }

    const draw = room.seatDraw;
    room.seats = applySeatDrawResult(room.seats, draw);
    syncSocketSeatIndices(room);
    delete room.seatDraw;
    room.updatedAt = clockNow();
    void persist(room.code, "room.seatDrawCompleted", { id: draw.id, cards: draw.cards });
    startHand(room);
    broadcastRoom(room);
    scheduleBot(room);
  }

  function startHand(room: Room): void {
    const previous = room.game;
    const previousWinner = previous?.settlement?.winnerSeat;
    const previousDealer = previous?.dealerSeat ?? 0;
    const previousRoundIndex = previous?.riichi?.roundIndex ?? 0;
    const dealerContinues = Boolean(
      previous &&
      (previousWinner === previousDealer ||
        (room.mode === "taiwan" && previous.phase === "draw") ||
        (room.mode === "riichi" && previous.settlement?.tenpaiSeats?.includes(previousDealer)))
    );
    const roundIndex = room.mode === "riichi" && previous ? (dealerContinues ? previousRoundIndex : previousRoundIndex + 1) : previousRoundIndex;
    const dealerSeat =
      room.mode === "riichi"
        ? roundIndex % 4
        : dealerContinues
          ? previousDealer
          : previous
            ? (previousDealer + 1) % 4
            : 0;
    const roundWind = room.mode === "riichi" ? (roundIndex >= 4 ? "south" : "east") : "east";
    const dealerStreak = previous && dealerContinues ? previous.dealerStreak + 1 : 0;
    room.game = (options.gameFactory ?? createGame)(room.seats, { mode: room.mode, config: room.config, dealerSeat, roundWind, roundIndex, dealerStreak });
    for (const seat of room.seats) {
      seat.ready = false;
    }
    room.updatedAt = clockNow();
    void persist(room.code, "game.started", { handId: room.game.handId, dealerSeat, dealerStreak, config: room.config });
  }

  function syncSocketSeatIndices(room: Room): void {
    for (const client of roomClients(room.code)) {
      if (client.data.roomCode !== room.code || client.data.role !== "player") {
        continue;
      }
      const seat = room.seats.find((candidate) => candidate.playerId === client.data.playerId);
      if (seat) {
        client.data.seatIndex = seat.seatIndex;
      }
    }
  }

  function afterGameMutation(room: Room): void {
    if (!room.game) {
      return;
    }
    privateStates.delete(room.game);
    for (const seat of room.seats) {
      const player = room.game.players[seat.seatIndex];
      if (!player) {
        continue;
      }
      seat.coins = player.coins;
      seat.connected = player.connected;
    }
    room.updatedAt = clockNow();
    const publicState = toPublicGameState(room.game);
    void persist(room.code, "game.updated", publicState);
    broadcastGame(room, publicState);
    if (room.game.settlement) {
      io.to(room.code).emit("game.settlement", room.game.settlement);
    }
    scheduleBot(room);
    scheduleAutoTingDiscard(room);
  }

  function scheduleBot(room: Room): void {
    if (closing || rooms.get(room.code) !== room) return;
    if (room.botTimer) {
      return;
    }
    room.botTimer = setTimeout(() => background(room, async () => {
      delete room.botTimer;
      await runBotStep(room);
    }), 450);
  }

  function scheduleAutoTingDiscard(room: Room): void {
    if (closing || rooms.get(room.code) !== room) return;
    if (room.autoTingTimer || !room.game || room.game.phase !== "playing") {
      return;
    }

    const currentSeat = room.game.currentSeat;
    const seat = room.seats[currentSeat];
    const player = room.game.players[currentSeat];
    if (!seat || seat.isBot || !player?.declaredTing || !player.drawnTileId) {
      return;
    }

    if (privateStateFor(room.game, currentSeat).legalActions.some((action) => action.type === "win")) {
      return;
    }

    room.autoTingTimer = setTimeout(() => background(room, () => {
      delete room.autoTingTimer;
      if (!room.game) {
        return;
      }
      const seatIndex = room.game.currentSeat;
      if (autoTingDiscardIfNeeded(room.game, seatIndex)) {
        void persist(room.code, "game.autoTingDiscard", { seatIndex });
        afterGameMutation(room);
      }
    }), 700);
  }

  async function runBotStep(room: Room): Promise<void> {
    if (!room.game || room.game.phase === "settled" || room.game.phase === "draw") {
      return;
    }

    try {
      if (room.game.phase === "claiming" && room.game.claimWindow) {
        const botClaim = await chooseRunnableBotClaim(room);
        if (!botClaim) {
          return;
        }
        const { seatIndex, action } = botClaim;
        applyClaim(room.game, seatIndex, action.type as "chow" | "pong" | "kong" | "win" | "pass", action.tileIds ?? []);
        await persist(room.code, "bot.claim", { seatIndex, type: action.type });
        afterGameMutation(room);
        return;
      }

      if (room.game.phase !== "playing") {
        return;
      }
      const seat = room.seats[room.game.currentSeat];
      if (!seat?.isBot) {
        return;
      }
      const actingSeat = room.game.currentSeat;
      const privateState = privateStateFor(room.game, actingSeat);
      const action = await botWorkers.run({ kind: "turn", privateState, context: buildBotDecisionContext(room.game, actingSeat), actions: [] });
      if (closing || rooms.get(room.code) !== room) return;
      if (!action) {
        return;
      }
      if (action.type === "win") {
        applySelfDrawWin(room.game, actingSeat);
      } else if (action.type === "declareRiichi") {
        applyDeclareRiichi(room.game, actingSeat);
      } else if (action.type === "declareTing") {
        applyDeclareTing(room.game, actingSeat);
      } else if (action.type === "kong") {
        applyKong(room.game, actingSeat, action.tileIds ?? [], action.meldId);
      } else if (action.type === "discard" && action.tileId) {
        applyDiscard(room.game, actingSeat, action.tileId);
      }
      await persist(room.code, "bot.action", { seatIndex: actingSeat, type: action.type });
      afterGameMutation(room);
    } catch (error) {
      fastify.log.error({ err: error, roomCode: room.code }, "Bot action failed");
    }
  }

  async function chooseRunnableBotClaim(room: Room): Promise<{ seatIndex: number; action: LegalAction } | undefined> {
    const game = room.game;
    if (!game?.claimWindow) {
      return undefined;
    }

    const pendingBotOptions = game.claimWindow.options
      .filter((option) => room.seats[option.seatIndex]?.isBot && !game.claimWindow!.passedSeatIndices.includes(option.seatIndex))
      .sort((left, right) => {
        const priority = highestClaimPriority(right.actions) - highestClaimPriority(left.actions);
        if (priority !== 0) return priority;
        return seatDistance(game.claimWindow!.fromSeat, left.seatIndex) - seatDistance(game.claimWindow!.fromSeat, right.seatIndex);
      });

    for (const option of pendingBotOptions) {
      const privateState = privateStateFor(game, option.seatIndex);
      const context = buildBotDecisionContext(game, option.seatIndex);
      const action = await botWorkers.run({ kind: "claim", privateState, context, actions: option.actions });
      if (!action || closing || rooms.get(room.code) !== room) return undefined;
      if (action.type === "pass" || !hasPendingClaimBlocker(game, option.seatIndex, action.type)) {
        return { seatIndex: option.seatIndex, action };
      }
    }

    return undefined;
  }

  function buildBotDecisionContext(game: CoreGame, seatIndex: number): BotDecisionContext {
    const player = game.players[seatIndex]!;
    const visiblePlayers: BotVisiblePlayer[] = game.players.map((publicPlayer) => ({
      seatIndex: publicPlayer.seatIndex,
      discards: publicPlayer.discards,
      melds: publicPlayer.melds.map((meld) =>
        meld.concealed && publicPlayer.seatIndex !== seatIndex
          ? {
            ...meld,
            tiles: []
          }
          : meld
      ),
      declaredTing: publicPlayer.declaredTing,
      ...(publicPlayer.declaredRiichi ? { declaredRiichi: true } : {})
    }));
    const extraTiles: Tile[] = [];
    if (game.lastDiscard) {
      extraTiles.push(game.lastDiscard.tile);
    }
    if (game.claimWindow) {
      extraTiles.push(game.claimWindow.discard);
    }
    const visibleTileCounts = buildVisibleTileCounts({
      knownTiles: player.hand,
      visiblePlayers,
      ownSeatIndex: seatIndex,
      extraTiles
    });

    const context: BotDecisionContext = {
      mode: game.mode,
      difficulty: game.config.aiDifficulty,
      seatIndex,
      dealerSeat: game.dealerSeat,
      seatWind: player.wind,
      roundWind: game.roundWind,
      dealerStreak: game.dealerStreak,
      handId: game.handId,
      config: game.config,
      melds: player.melds,
      flowers: player.flowers,
      declaredTing: player.declaredTing,
      declaredHeavenTing: player.declaredHeavenTing,
      declaredEarthTing: player.declaredEarthTing,
      isAfterKong: Boolean(player.drawnTileId?.startsWith("supplement:")),
      isLastTile: game.wall.length <= (game.mode === "riichi" ? 14 : 16),
      isInitialWin: seatIndex === game.dealerSeat && !player.firstDiscardMade && !player.firstDrawMade,
      isFirstDrawWin: seatIndex !== game.dealerSeat && player.firstDrawMade && !player.firstDiscardMade,
      visiblePlayers,
      visibleTileCounts,
      wallCount: game.wall.length
    };
    if (game.claimWindow) {
      context.claimDiscard = game.claimWindow.discard;
      context.claimFromSeat = game.claimWindow.fromSeat;
    }
    return context;
  }

  function hasPendingClaimBlocker(game: CoreGame, seatIndex: number, claimType: LegalAction["type"]): boolean {
    if (!game.claimWindow) {
      return false;
    }
    const priority = claimPriority(claimType);
    for (const option of game.claimWindow.options) {
      if (option.seatIndex === seatIndex || game.claimWindow.passedSeatIndices.includes(option.seatIndex)) {
        continue;
      }
      const highest = highestClaimPriority(option.actions);
      if (highest > priority) {
        return true;
      }
      if (highest === priority && seatDistance(game.claimWindow.fromSeat, option.seatIndex) < seatDistance(game.claimWindow.fromSeat, seatIndex)) {
        return true;
      }
    }
    return false;
  }

  function highestClaimPriority(actions: LegalAction[]): number {
    return Math.max(...actions.map((action) => claimPriority(action.type)));
  }

  function claimPriority(type: LegalAction["type"]): number {
    if (type === "win") return 3;
    if (type === "pong" || type === "kong") return 2;
    if (type === "chow") return 1;
    return 0;
  }

  function toAdminRoomSource(room: Room): AdminRoomSource {
    const publicGame = room.game ? toPublicGameState(room.game) : undefined;
    let spectators = 0;
    for (const socket of roomClients(room.code)) {
      if (socket.data.roomCode === room.code && socket.data.role === "spectator") {
        spectators += 1;
      }
    }

    return {
      code: room.code,
      mode: room.mode,
      hostPlayerId: room.hostPlayerId,
      seats: room.seats,
      phase: room.seatDraw ? "seatDraw" : publicGame?.phase ?? "waiting",
      ...(publicGame ? { handId: publicGame.handId, wallCount: publicGame.wallCount } : {}),
      spectators,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt
    };
  }

  function disconnectRoomClients(roomCode: string, reason: string | undefined): void {
    const message = reason ? `房間已由管理員關閉：${reason}` : "房間已由管理員關閉。";
    for (const socket of roomClients(roomCode)) {
      if (socket.data.roomCode !== roomCode) {
        continue;
      }
      socket.emit("room.closed", { message });
      socket.disconnect(true);
    }
  }

  function setConnected(room: Room, playerId: string, connected: boolean): void {
    const seat = room.seats.find((candidate) => candidate.playerId === playerId);
    if (!seat) {
      return;
    }
    seat.connected = connected;
    if (room.game) {
      room.game.players[seat.seatIndex]!.connected = connected;
    }
    room.updatedAt = clockNow();
  }

  function clearDisconnectTimer(room: Room, playerId: string): void {
    const timer = room.disconnectTimers.get(playerId);
    if (timer) {
      clearTimeout(timer);
      room.disconnectTimers.delete(playerId);
    }
  }

  function requirePlayerSeatIndex(socket: MahjongSocket): number {
    if (socket.data.role !== "player" || typeof socket.data.seatIndex !== "number") {
      throw new AppError("ACTION_REJECTED", "觀戰者不能操作牌局。");
    }
    const room = requireRoom(socket.data.roomCode);
    const seat = room.seats.find((candidate) => candidate.playerId === socket.data.playerId);
    if (!seat || seat.isBot || seat.seatIndex !== socket.data.seatIndex || activePlayers.get(`${room.code}:${socket.data.playerId}`) !== socket.id) throw new AppError("NOT_SEATED", "您已不在此座位，請重新進入房間。", 403);
    return seat.seatIndex;
  }

  async function handleSocketAction(_socket: MahjongSocket, action: () => Promise<void>): Promise<void> {
    await action();
  }

  async function handleGameAction(socket: MahjongSocket, type: string, action: () => void): Promise<void> {
    await handleSocketAction(socket, async () => {
      const seatIndex = requirePlayerSeatIndex(socket);
      action();
      await persist(socket.data.roomCode, type, { playerId: socket.data.playerId, seatIndex });
    });
  }

  function authenticateRequest(authorization: string | undefined): GuestSession | undefined {
    return sessions.authenticate(authorization);
  }

  function requireRoom(code: string): Room {
    const room = rooms.get(code);
    if (!room) {
      throw new AppError("ROOM_NOT_FOUND", "房間不存在或已失效，請重新建立房間。", 404);
    }
    return room;
  }

  function requireSeat(room: Room, playerId: string): PlayerSeat {
    const seat = room.seats.find((candidate) => candidate.playerId === playerId);
    if (!seat) {
      throw new AppError("NOT_SEATED", "您已不在此房間座位。", 403);
    }
    return seat;
  }

  function requireGame(room: Room): CoreGame {
    if (!room.game) {
      throw new AppError("GAME_NOT_STARTED", "牌局尚未開始。", 409);
    }
    return room.game;
  }

  async function persist(roomCode: string, type: string, payload: unknown): Promise<void> {
    void writer.enqueue({
      id: `event_${nanoid(16)}`,
      roomCode,
      type,
      payload,
      createdAt: clockNow()
    });
  }

  function createRoomCode(): string {
    let code = "";
    do {
      code = nanoid(6).replace(/[-_]/g, "A").toUpperCase();
    } while (rooms.has(code));
    return code;
  }

}
