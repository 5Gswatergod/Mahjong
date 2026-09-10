// Requires the isolated mahjong-db-validation container; never target a production database.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
import pg from "pg";
import { createMahjongServer } from "../apps/server/dist/server.js";
import { PgEventStore } from "../apps/server/dist/event-store.js";
const exec = promisify(execFile);
const container = "mahjong-db-validation";
const info = JSON.parse((await exec("docker", ["inspect", container])).stdout)[0];
assert(info.Config.Env.includes("POSTGRES_DB=mahjong_validation"));
assert(info.Config.Env.includes("POSTGRES_PASSWORD=local-validation-only"));
const port = Number(info.NetworkSettings.Ports["5432/tcp"][0].HostPort);
const connection = { host: "127.0.0.1", port, user: "postgres", password: "local-validation-only", database: "mahjong_validation" };
const store = new PgEventStore(connection);
const app = await createMahjongServer({ logger: false, eventStore: store, adminPassword: "", maintenanceIntervalMs: 1000 });
const url = await app.fastify.listen({ host: "127.0.0.1", port: 0 });
const report = { timestamp: new Date().toISOString(), postgresImage: info.Config.Image };
try {
  const event = { id: "verification-idempotent", roomCode: "VERIFY", type: "verify", payload: { safe: true }, createdAt: Date.now() };
  await store.append(event); await store.append(event);
  const probe = new pg.Pool(connection);
  assert.equal(Number((await probe.query("select count(*) from mahjong_events where id=$1", [event.id])).rows[0].count), 1);
  await probe.end();
  report.idempotentWrite = true;
  assert.equal((await fetch(`${url}/ready`)).status, 200);
  await exec("docker", ["stop", "--time", "5", container]);
  await store.checkHealth();
  report.readinessDuringOutage = (await fetch(`${url}/ready`)).status;
  assert.equal(report.readinessDuringOutage, 503);
  const guest = (await app.fastify.inject({ method: "POST", url: "/api/auth/guest", payload: {} })).json();
  const headers = { authorization: `Bearer ${guest.token}` };
  const room = await app.fastify.inject({ method: "POST", url: "/api/rooms", headers, payload: {} });
  assert.equal(room.statusCode, 200);
  for (let attempt = 0; attempt < 60 && !app.diagnostics().lostEvents; attempt++) await new Promise((resolve) => setTimeout(resolve, 100));
  report.lostEventsDuringOutage = app.diagnostics().lostEvents;
  assert(report.lostEventsDuringOutage > 0);
  assert.equal((await fetch(`${url}/health`)).status, 200);
  await exec("docker", ["start", container]);
  for (let attempt = 0; attempt < 50; attempt++) {
    await store.checkHealth();
    if (store.isHealthy()) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(store.isHealthy());
  const added = await app.fastify.inject({ method: "POST", url: `/api/rooms/${room.json().code}/bots`, headers, payload: { seatIndex: 1 } });
  assert.equal(added.statusCode, 200);
  for (let attempt = 0; attempt < 50 && app.diagnostics().pendingEvents; attempt++) await new Promise((resolve) => setTimeout(resolve, 100));
  report.readinessAfterRecovery = (await fetch(`${url}/ready`)).status;
  assert.equal(report.readinessAfterRecovery, 200);
  report.passed = true;
} finally { await app.close(); }
await writeFile("docs/postgres-verification.json", JSON.stringify(report, null, 2));
console.log(report);
