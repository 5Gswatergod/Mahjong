import type { FastifyInstance } from "fastify";
import { existsSync, readFileSync } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { AppError, publicError, type RateLimiter } from "./security.js";
import type { RoomQueue, EventWriter } from "./runtime.js";
import type { EventStore } from "./event-store.js";

export function registerHttpSecurity(fastify: FastifyInstance, context: {
  staticDir: string; webOrigin: string; clockNow: () => number; isClosing: () => boolean;
  roomQueue: RoomQueue; limiter: RateLimiter; writer: EventWriter; eventStore: EventStore;
}): void {
  const { staticDir, webOrigin, clockNow, isClosing, roomQueue, limiter, writer, eventStore } = context;
  const socketOrigin = webOrigin.replace(/^http/, "ws");
  const indexFile = path.join(staticDir, "index.html");
  const inlineHashes = existsSync(indexFile)
    ? [...readFileSync(indexFile, "utf8").matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
      .filter((match) => match[1]?.trim()).map((match) => `'sha256-${createHash("sha256").update(match[1]!).digest("base64")}'`).join(" ")
    : "";
  fastify.addHook("onRequest", async (request, reply) => {
    if (webOrigin.startsWith("https://")) reply.header("Strict-Transport-Security", "max-age=31536000");
    reply.headers({
      "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      "Content-Security-Policy": `default-src 'self'; script-src 'self' ${inlineHashes}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self' ${webOrigin} ${socketOrigin}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`
    });
    const route = request.url.split("?")[0]!;
    if (route.startsWith("/api") || route === "/ready") reply.header("Cache-Control", "no-store");
    if (!route.startsWith("/api")) return;
    if (isClosing()) throw new AppError("MAINTENANCE", "伺服器維護中，請稍後再試。", 503);
    const category = route === "/api/auth/guest" && request.method === "POST" ? "guest" : route === "/api/rooms" ? "create" : route === "/api/admin/session" && request.method === "POST" ? "admin" : "api";
    const max = { guest: 120, create: 60, admin: 20, api: 1200 }[category];
    if (!limiter.take(`http:${category}:${request.ip}`, max, 60_000, clockNow()) ||
      (request.headers.authorization && !limiter.take(`identity:${category}:${createHash("sha256").update(request.headers.authorization).digest("hex")}`, category === "create" ? 6 : 300, 60_000, clockNow()))) {
      reply.header("Retry-After", "60");
      throw new AppError("RATE_LIMITED", "操作太頻繁，請稍後再試。", 429);
    }
    if (request.headers.origin && request.headers.origin !== webOrigin) throw new AppError("ORIGIN_REJECTED", "不允許此來源的請求。", 403);
    if (route.startsWith("/api/admin/") && !["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      const cookieValue = request.cookies.mahjong_csrf;
      const token = request.headers["x-csrf-token"];
      const unsigned = cookieValue ? request.unsignCookie(cookieValue) : undefined;
      if (!unsigned?.valid || typeof unsigned.value !== "string" || typeof token !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(token) || token.length !== unsigned.value.length || !timingSafeEqual(Buffer.from(token), Buffer.from(unsigned.value))) {
        throw new AppError("CSRF_REJECTED", "驗證已過期，請重新整理頁面後再試。", 403);
      }
    }
  });
  fastify.setErrorHandler((error, request, reply) => {
    const httpStatus = error && typeof error === "object" && "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : 500;
    const status = error instanceof z.ZodError ? 400 : error instanceof AppError ? error.statusCode : httpStatus < 500 ? httpStatus : 500;
    if (status >= 500) request.log.error({ err: error }, "Request failed");
    const body = publicError(error);
    return reply.code(status).send(status === 413 ? { code: "PAYLOAD_TOO_LARGE", message: "送出的資料過大。" } : body);
  });
  fastify.addHook("onRoute", (route) => {
    if (!["POST", "PATCH", "DELETE"].some((method) => ([] as string[]).concat(route.method).includes(method))) return;
    const handler = route.handler;
    route.handler = function(request, reply) {
      const params = request.params as { code?: unknown };
      const key = typeof params?.code === "string" ? params.code.toUpperCase() : "__lobby__";
      return roomQueue.run(key, () => {
        if (isClosing()) throw new AppError("MAINTENANCE", "伺服器維護中，請稍後再試。", 503);
        return handler.call(this, request, reply);
      });
    };
  });
  fastify.get("/ready", async (_request, reply) => reply.code(isClosing() || writer.degraded || eventStore.isHealthy?.() === false ? 503 : 200).send({ ready: !isClosing() && !writer.degraded && eventStore.isHealthy?.() !== false }));

}
