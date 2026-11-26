import { toPublicGameState, type CoreGame } from "@taiwan-mahjong/game-core";
import type { PrivatePlayerState, RoomSnapshot } from "@taiwan-mahjong/shared";
import type { GameSocket } from "./socket-actions.js";
import type { Room } from "./room-state.js";

export function createRoomBroadcaster(context: {
  clients: (code: string) => GameSocket[];
  socketById: (id: string) => GameSocket | undefined;
  snapshot: (room: Room) => RoomSnapshot;
  privateState: (game: CoreGame, seatIndex: number) => PrivatePlayerState;
  seatIndex: (socket: GameSocket) => number;
}) {
  function sendPrivate(room: Room, socket: GameSocket): void {
    if (!room.game || socket.data.role !== "player") return;
    const seatIndex = context.seatIndex(socket);
    if (room.game.players[seatIndex]?.playerId !== socket.data.playerId) return;
    const state = context.privateState(room.game, seatIndex);
    socket.emit("game.privateState", state);
    socket.emit("game.actionRequired", state.legalActions);
  }
  function broadcastGame(room: Room, state = room.game ? toPublicGameState(room.game) : undefined): void {
    if (!room.game) return;
    if (!state) return;
    for (const socket of context.clients(room.code)) {
      socket.emit("game.publicState", state);
      sendPrivate(room, socket);
    }
  }
  function broadcastRoom(room: Room): void {
    const snapshot = context.snapshot(room);
    for (const socket of context.clients(room.code)) socket.emit("room.snapshot", snapshot);
    if (snapshot.game) broadcastGame(room, snapshot.game);
  }
  function emitFullState(room: Room, id: string): void {
    const socket = context.socketById(id);
    if (!socket || !socket.rooms.has(room.code)) return;
    const snapshot = context.snapshot(room);
    socket.emit("room.snapshot", snapshot);
    if (snapshot.game) socket.emit("game.publicState", snapshot.game);
    sendPrivate(room, socket);
  }
  return { broadcastGame, broadcastRoom, emitFullState };
}
