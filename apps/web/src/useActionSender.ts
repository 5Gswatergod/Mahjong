import { useCallback, useEffect, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import type { ActionAck, ClientToServerEvents, ServerToClientEvents } from "@taiwan-mahjong/shared";

export function useActionSender(socket: Socket<ServerToClientEvents, ClientToServerEvents> | null, reportError: (message: string) => void) {
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const reset = useCallback(() => {
    generation.current++;
    if (timer.current) clearTimeout(timer.current);
    locked.current = false; setPending(false);
  }, []);
  useEffect(() => {
    reset();
    socket?.on("disconnect", reset);
    socket?.on("connection.recovered", reset);
    return () => { socket?.off("disconnect", reset); socket?.off("connection.recovered", reset); reset(); };
  }, [socket, reset]);
  const send = useCallback((dispatch: (ack: ActionAck) => void) => {
    if (!socket?.connected || locked.current) return;
    locked.current = true; setPending(true);
    const current = ++generation.current;
    timer.current = setTimeout(() => {
      if (current !== generation.current || !socket.connected) return;
      reportError("操作回應逾時，正在重新同步；不會重送出牌。");
      socket.emit("game.resync", (result) => {
        if (current !== generation.current) return;
        if (!result.ok) reportError(result.error.message);
        reset();
      });
    }, 5000);
    dispatch((result) => {
      if (current !== generation.current) return;
      if (!result.ok) reportError(result.error.message);
      reset();
    });
  }, [socket, reportError, reset]);
  return { pending, send };
}
