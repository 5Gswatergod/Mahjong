// Local acceptance server: never reads production database credentials.
import { createMahjongServer } from "../apps/server/dist/server.js";
import { MemoryEventStore } from "../apps/server/dist/event-store.js";
const port = Number(process.env.PREVIEW_PORT ?? 4173);
const app = await createMahjongServer({
  eventStore: new MemoryEventStore(),
  adminPassword: "local-preview-only",
  webOrigin: `http://127.0.0.1:${port}`,
  logger: false
});
await app.fastify.listen({ host: "127.0.0.1", port });
console.log(`Local acceptance server: http://127.0.0.1:${port}`);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void app.close());
