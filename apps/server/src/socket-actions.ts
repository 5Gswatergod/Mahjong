import type { Socket } from "socket.io";
import type { ClientToServerEvents, ServerToClientEvents, SocketData } from "@taiwan-mahjong/shared";
import { z } from "zod";
import { AppError, publicError, socketSchemas, type RateLimiter } from "./security.js";
import type { RoomQueue } from "./runtime.js";
import type { Room } from "./room-state.js";
export type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
export function createSocketActions(socket: GameSocket, context: {
  room: Room; roomQueue: RoomQueue; clockNow: () => number; limiter: RateLimiter; validate: () => void;
}) {
  const { room, roomQueue, clockNow, limiter, validate } = context;
  return function onAction<K extends keyof typeof socketSchemas>(event: K, action: (payload: z.infer<(typeof socketSchemas)[K]>) => void | Promise<void>) {
    const listener = (...args: unknown[]) => {
      const last = args[args.length - 1];
      const ack = typeof last === "function" ? last as import("@taiwan-mahjong/shared").ActionAck : undefined;
      const inputs = ack ? args.slice(0, -1) : args;
      if (!limiter.take(`socket:${socket.id}`, 60, 1000, clockNow()) || !limiter.take(`player:${socket.data.playerId}`, 120, 1000, clockNow())) {
        const error = { code: "RATE_LIMITED", message: "操作太頻繁，請稍後再試。" };
        socket.emit("game.error", error); ack?.({ ok: false, error }); return;
      }
      void roomQueue.run(room.code, async () => {
        if (inputs.length > 1) throw new AppError("INVALID_INPUT", "輸入格式不正確。");
        const payload = socketSchemas[event].parse(inputs[0]);
        validate();
        room.lastHumanAt = clockNow();
        await action(payload as z.infer<(typeof socketSchemas)[K]>);
        ack?.({ ok: true });
      }).catch((error: unknown) => {
        const result = publicError(error);
        socket.emit("game.error", result);
        ack?.({ ok: false, error: result });
      });
    };
    socket.on(event, listener as never);
  }

}
