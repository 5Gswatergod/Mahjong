import { toPublicGameState, type CoreGame } from "@taiwan-mahjong/game-core";
import type { GameMode, GameConfig, PlayerSeat, SeatDrawResult, RoomSnapshot } from "@taiwan-mahjong/shared";

export interface Room {
  code: string;
  mode: GameMode;
  config: GameConfig;
  hostPlayerId: string;
  seats: PlayerSeat[];
  seatDraw?: SeatDrawResult;
  game?: CoreGame;
  createdAt: number;
  updatedAt: number;
  lastHumanAt: number;
  disconnectTimers: Map<string, NodeJS.Timeout>;
  seatDrawTimer?: NodeJS.Timeout;
  botTimer?: NodeJS.Timeout;
  autoTingTimer?: NodeJS.Timeout;
}



export function roomSnapshot(room: Room, time = Date.now()): RoomSnapshot {
  return {
    code: room.code,
    mode: room.mode,
    config: room.config,
    serverTime: time,
    hostPlayerId: room.hostPlayerId,
    seats: room.seats,
    ...(room.seatDraw ? { seatDraw: room.seatDraw } : {}),
    ...(room.game ? { game: toPublicGameState(room.game) } : {}),
    createdAt: room.createdAt,
    updatedAt: room.updatedAt
  };
}

export function disposeRoom(room: Room): void {
  for (const timer of room.disconnectTimers.values()) {
    clearTimeout(timer);
  }
  room.disconnectTimers.clear();
  if (room.seatDrawTimer) clearTimeout(room.seatDrawTimer);
  if (room.botTimer) clearTimeout(room.botTimer);
  if (room.autoTingTimer) clearTimeout(room.autoTingTimer);
}

