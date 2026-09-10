// Default is a read-only preview. Apply requires a recent verified backup and database confirmation.
import { parseArgs } from "node:util";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import pg from "pg";
import { resolveDatabaseConnection } from "../apps/server/dist/event-store.js";

const { values } = parseArgs({ options: { days: { type: "string" }, apply: { type: "boolean" }, backup: { type: "string" }, "confirm-database": { type: "string" }, "max-rows": { type: "string", default: "10000" } } });
const days = Number(values.days), maxRows = Number(values["max-rows"]);
if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error("Specify --days between 1 and 3650");
if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 100000) throw new Error("--max-rows must be between 1 and 100000");
const connection = resolveDatabaseConnection();
if (!connection) throw new Error("Database configuration is required");
const pool = new pg.Pool({ ...(typeof connection === "string" ? { connectionString: connection } : connection), max: 1, connectionTimeoutMillis: 3000, statement_timeout: 5000 });
const cutoff = new Date(Date.now() - days * 86400000);
try {
  const state = (await pool.query("select current_database() as database, pg_database_size(current_database())::text as bytes")).rows[0];
  const preview = (await pool.query("select count(*)::text as eligible, min(created_at) as oldest from mahjong_events where created_at < $1 and type not like 'admin.%'", [cutoff])).rows[0];
  const report = { mode: values.apply ? "apply" : "preview", database: state.database, databaseBytes: state.bytes, cutoff: cutoff.toISOString(), eligible: preview.eligible, oldest: preview.oldest, auditEventsPreserved: true, deleted: 0 };
  if (values.apply) {
    if (values["confirm-database"] !== state.database || !values.backup) throw new Error("Apply requires --confirm-database and --backup");
    const details = await stat(values.backup);
    if (!details.isFile() || details.size === 0 || Date.now() - details.mtimeMs > 86400000) throw new Error("Backup must be a nonempty file created within 24 hours");
    const expected = (await readFile(`${values.backup}.sha256`, "utf8")).trim().split(/\s+/)[0];
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(values.backup)) hash.update(chunk);
    if (!/^[a-f0-9]{64}$/.test(expected ?? "") || hash.digest("hex") !== expected) throw new Error("Backup checksum verification failed");
    while (report.deleted < maxRows) {
      const removed = await pool.query("with batch as (select id from mahjong_events where created_at < $1 and type not like 'admin.%' order by created_at, id limit $2 for update skip locked) delete from mahjong_events e using batch where e.id=batch.id", [cutoff, Math.min(500, maxRows - report.deleted)]);
      report.deleted += removed.rowCount ?? 0;
      if (!removed.rowCount) break;
    }
  }
  console.log(JSON.stringify(report, null, 2));
} finally { await pool.end(); }
