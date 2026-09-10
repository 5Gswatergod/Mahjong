// Compare payloads using the same deterministic game, without starting a service.
import { createGame, toPublicGameState } from "../packages/game-core/dist/index.js";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";

const seats = ["east", "south", "west", "north"].map((wind, seatIndex) => ({ wind, seatIndex, playerId: `p${seatIndex}`, name: `P${seatIndex}`, coins: 10000, ready: true, connected: true }));
const payloads = ["taiwan", "riichi"].map((mode) => {
  const game = createGame(seats, { mode, random: () => 0.42 });
  const before = Buffer.byteLength(JSON.stringify(toPublicGameState(game, { revealHands: true })));
  const after = Buffer.byteLength(JSON.stringify(toPublicGameState(game)));
  return { mode, spectatorPublicStateBytesBefore: before, spectatorPublicStateBytesAfter: after, reductionPercent: Number(((1 - after / before) * 100).toFixed(2)) };
});
const chunks = [];
for (const file of await readdir("apps/web/dist/assets")) {
  if (!/\.(js|css)$/.test(file)) continue;
  const data = await readFile(`apps/web/dist/assets/${file}`);
  chunks.push({ file, bytes: data.length, gzipBytes: gzipSync(data).length });
}
const initialJs = chunks.filter((chunk) => /^(index-|App-|useDialogFocus-).*\.js$/.test(chunk.file)).reduce((sum, chunk) => sum + chunk.gzipBytes, 0);
const report = {
  generatedAt: new Date().toISOString(),
  methodology: "Payload comparison uses the same deterministic CoreGame and the old revealHands projection. It excludes transport framing/compression. Broadcast traversal and App timer counts are source-level comparisons, not a React Profiler trace. Initial JS includes entry, lazy App and its shared hook; excludes images/audio.",
  payloads, chunks,
  initialJsGzipBytes: initialJs,
  baselineInitialJsGzipBytesRounded: 89090,
  baselineCssGzipBytesRounded: 17300,
  broadcastSocketsVisitedAt100Connections5PerRoom: { before: 100, after: 5 },
  publicProjectionsPerGameBroadcast: { before: 2, after: 1 },
  appRootCountdownStateUpdatesPerSecond: { before: 4, after: 0 }
};
await writeFile("docs/performance-comparison.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
