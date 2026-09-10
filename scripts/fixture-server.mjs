// Deterministic browser fixtures. Bound to loopback; never included in production image.
import { createMahjongServer } from "../apps/server/dist/server.js";
import { MemoryEventStore } from "../apps/server/dist/event-store.js";
import { createGame, createTileFromKey, applyDiscard } from "../packages/game-core/dist/index.js";

function gameFactory(seats, options) {
  const owner = seats.find((seat) => seat.name?.startsWith("驗收:"));
  if (!owner) return createGame(seats, options);
  const scenario = owner.name.split(":")[1];
  const selfDraw = scenario === "自摸" || scenario === "槓";
  const fromSeat = selfDraw ? owner.seatIndex : (owner.seatIndex + 3) % 4;
  const game = createGame(seats, { ...options, dealerSeat: fromSeat });
  const mode = options.mode;
  let serial = 0;
  const tiles = (keys) => keys.map((key) => ({ ...createTileFromKey(key), id: `fixture:${serial++}` }));
  const junk = ["dots:1", "dots:2", "dots:4", "dots:5", "dots:7", "dots:8", "bamboo:1", "bamboo:2", "bamboo:4", "bamboo:5", "bamboo:7", "bamboo:8", "wind:east", "wind:south", "wind:west", "wind:north"];
  for (const player of game.players) {
    player.hand = tiles(junk.slice(0, mode === "riichi" ? 13 : 16));
    player.flowers = []; player.melds = []; player.discards = [];
    player.firstDiscardMade = true; player.firstDrawMade = true;
    delete player.drawnTileId;
  }
  const ownerPlayer = game.players[owner.seatIndex];
  const target = scenario === "胡" || scenario === "自摸" ? "characters:4" : "characters:3";
  const winning = ["characters:2", "characters:3", "dots:2", "dots:3", "dots:4", "bamboo:2", "bamboo:3", "bamboo:4", "bamboo:6", "bamboo:7", "bamboo:8", "dots:5", "dots:5"];
  if (mode !== "riichi") winning.push("dots:6", "dots:7", "dots:8");
  if (scenario === "胡" || scenario === "自摸") ownerPlayer.hand = tiles(selfDraw ? [...winning, target] : winning);
  else {
    const match = scenario === "吃" ? ["characters:1", "characters:2"] : Array(scenario === "槓" ? 4 : 2).fill(target);
    ownerPlayer.hand = tiles([...match, ...junk.slice(0, (mode === "riichi" ? 13 : 16) + Number(selfDraw) - match.length)]);
  }
  if (selfDraw) ownerPlayer.drawnTileId = ownerPlayer.hand.at(-1).id;
  else {
    const discard = tiles([target])[0];
    game.players[fromSeat].hand.push(discard);
    game.players[fromSeat].drawnTileId = discard.id;
    applyDiscard(game, fromSeat, discard.id);
  }
  return game;
}

const app = await createMahjongServer({ logger: false, adminPassword: "", eventStore: new MemoryEventStore(), gameFactory, webOrigin: "http://127.0.0.1:4174" });
await app.fastify.listen({ host: "127.0.0.1", port: 4174 });
console.log("Deterministic browser fixtures: http://127.0.0.1:4174");
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void app.close());
