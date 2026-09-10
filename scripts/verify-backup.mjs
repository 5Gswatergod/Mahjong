// Restore rehearsal only in the labeled local validation container.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const exec = promisify(execFile);
const container = "mahjong-db-validation";
const docker = async (...args) => (await exec("docker", args)).stdout.trim();
const info = JSON.parse(await docker("inspect", container))[0];
assert.equal(info.Config.Labels["mahjong.validation"], "true");
assert(info.Config.Env.includes("POSTGRES_DB=mahjong_validation"));
const sql = (database, query) => docker("exec", container, "psql", "-U", "postgres", "-d", database, "-At", "-v", "ON_ERROR_STOP=1", "-c", query);
assert.equal(await sql("postgres", "select count(*) from pg_database where datname='mahjong_restore_validation'"), "0", "Restore target already exists; refusing to overwrite");
const fingerprint = "select count(*) || ':' || md5(coalesce(string_agg(row_to_json(t)::text, '' order by id), '')) from mahjong_events t";
const before = await sql("mahjong_validation", fingerprint);
await docker("exec", container, "pg_dump", "-U", "postgres", "-d", "mahjong_validation", "-Fc", "--no-owner", "--no-acl", "-f", "/tmp/mahjong-validation.dump");
await docker("exec", container, "pg_restore", "--list", "/tmp/mahjong-validation.dump");
await docker("cp", `${container}:/tmp/mahjong-validation.dump`, ".performance/postgres-backup.dump");
await writeFile(".performance/postgres-backup.dump.sha256", createHash("sha256").update(await readFile(".performance/postgres-backup.dump")).digest("hex") + "  postgres-backup.dump\n");
await docker("exec", container, "createdb", "-U", "postgres", "mahjong_restore_validation");
let after;
try {
  await docker("exec", container, "pg_restore", "-U", "postgres", "-d", "mahjong_restore_validation", "--exit-on-error", "--no-owner", "--no-acl", "/tmp/mahjong-validation.dump");
  after = await sql("mahjong_restore_validation", fingerprint);
  assert.equal(after, before);
} finally {
  await docker("exec", container, "dropdb", "-U", "postgres", "mahjong_restore_validation");
}
const report = { timestamp: new Date().toISOString(), image: info.Config.Image, source: "isolated validation database", fingerprintMatches: after === before, archive: ".performance/postgres-backup.dump", passed: true };
await writeFile("docs/backup-verification.json", JSON.stringify(report, null, 2));
console.log(report);
