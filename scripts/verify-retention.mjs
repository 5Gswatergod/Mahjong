import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
import pg from "pg";
const exec = promisify(execFile);
const info = JSON.parse((await exec("docker", ["inspect", "mahjong-db-validation"])).stdout)[0];
assert.equal(info.Config.Labels["mahjong.validation"], "true");
assert(info.Config.Env.includes("POSTGRES_DB=mahjong_validation"));
const port = info.NetworkSettings.Ports["5432/tcp"][0].HostPort;
const env = { ...process.env, DATABASE_URL: "", POSTGRES_HOST: "127.0.0.1", POSTGRES_PORT: port, POSTGRES_USER: "postgres", POSTGRES_PASSWORD: "local-validation-only", POSTGRES_DB: "mahjong_validation" };
const pool = new pg.Pool({ host: "127.0.0.1", port: Number(port), user: "postgres", password: "local-validation-only", database: "mahjong_validation" });
const ids = ["retention-old-1", "retention-old-2", "retention-audit", "retention-recent"];
const insertedIds = [];
try {
  assert.equal(Number((await pool.query("select count(*) from mahjong_events where id=any($1)", [ids])).rows[0].count), 0);
  for (const [index, id] of ids.entries()) {
    await pool.query("insert into mahjong_events(id,room_code,type,payload,created_at) values ($1,'RETENT',$2,'{}',now()-$3::interval)", [id, index === 2 ? "admin.roomClosed" : "game.test", index === 3 ? "1 day" : "40 days"]);
    insertedIds.push(id);
  }
  const run = async (...args) => JSON.parse((await exec(process.execPath, ["scripts/event-retention.mjs", "--days", "30", ...args], { env })).stdout);
  const preview = await run();
  assert(Number(preview.eligible) >= 2);
  assert.equal(Number((await pool.query("select count(*) from mahjong_events where id=any($1)", [ids])).rows[0].count), 4);
  await assert.rejects(run("--apply", "--confirm-database", "wrong", "--backup", ".performance/postgres-backup.dump"));
  await exec(process.execPath, ["scripts/verify-backup.mjs"]);
  const applied = await run("--apply", "--confirm-database", "mahjong_validation", "--backup", ".performance/postgres-backup.dump", "--max-rows", "1");
  assert.equal(applied.deleted, 1);
  assert.equal(Number((await pool.query("select count(*) from mahjong_events where id=any($1)", [[ids[2], ids[3]]])).rows[0].count), 2);
  const report = { timestamp: new Date().toISOString(), previewDoesNotDelete: true, databaseConfirmationRequired: true, backupRestoreVerified: true, boundedDeletion: true, auditAndRecentEventsPreserved: true, passed: true };
  await writeFile("docs/retention-verification.json", JSON.stringify(report, null, 2));
  console.log(report);
} finally {
  await pool.query("delete from mahjong_events where id=any($1)", [insertedIds]);
  await pool.end();
}
