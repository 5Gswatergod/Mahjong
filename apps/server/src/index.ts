import { createMahjongServer } from "./server.js";

const app = await createMahjongServer();
await app.fastify.listen({ port: Number(process.env.PORT ?? 4000), host: "0.0.0.0" });
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 10_000);
    deadline.unref();
    void app.close().then(() => clearTimeout(deadline), (error: unknown) => {
      app.fastify.log.error(error); process.exitCode = 1;
    });
  });
}
