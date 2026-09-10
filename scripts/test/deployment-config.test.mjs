import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
const config = () => ({
  services: {
    mahjong: { environment: { POSTGRES_PASSWORD: "local-test-random-secret-123456789", ADMIN_PASSWORD: "", WEB_ORIGIN: "https://mahjong.example", TRUSTED_PROXIES: "172.30.251.2" }, networks: { proxy: { ipv4_address: "172.30.251.3" }, database: null }, ports: [{ host_ip: "127.0.0.1" }], read_only: true, cap_drop: ["ALL"], security_opt: ["no-new-privileges:true"] },
    caddy: { environment: { APP_DOMAIN: "mahjong.example" }, networks: { proxy: { ipv4_address: "172.30.251.2" } } },
    postgres: { networks: { database: null } }
  }, networks: { database: { internal: true } }
});
const run = (value) => spawnSync(process.execPath, ["scripts/check-deployment-config.mjs"], { input: JSON.stringify(value), encoding: "utf8" });
test("accepts resolved Compose networks including null service network values", () => assert.equal(run(config()).status, 0));

test("accepts custom dashboard passwords below 24 characters and at the login limit", () => {
  for (const password of ["a", "TablePass9!", "我的雀局密碼", "example-is-my-word", "a".repeat(256)]) {
    const value = config(); value.services.mahjong.environment.ADMIN_PASSWORD = password;
    assert.equal(run(value).status, 0);
  }
});

test("rejects unusable dashboard passwords without printing them", () => {
  for (const password of ["replace-with-a-long-random-admin-password", "a".repeat(257), 12345]) {
    const value = config(); value.services.mahjong.environment.ADMIN_PASSWORD = password;
    const result = run(value);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ADMIN_PASSWORD/);
    assert(!result.stderr.includes(String(password)));
  }
});

test("custom dashboard passwords do not relax database password requirements", () => {
  const value = config(); value.services.mahjong.environment.ADMIN_PASSWORD = "TablePass9!";
  value.services.mahjong.environment.POSTGRES_PASSWORD = "short";
  const result = run(value);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /POSTGRES_PASSWORD requires at least 24/);
  assert(!result.stderr.includes("ADMIN_PASSWORD"));
});
test("rejects placeholder credentials without printing the supplied secret", () => {
  const value = config(); value.services.mahjong.environment.POSTGRES_PASSWORD = "replace-with-a-long-random-password";
  const result = run(value); assert.equal(result.status, 1); assert(!result.stderr.includes(value.services.mahjong.environment.POSTGRES_PASSWORD));
});
test("rejects an exposed database and a publicly bound application", () => {
  const value = config(); value.services.postgres.ports = [{ published: "5432" }]; value.services.mahjong.ports[0].host_ip = "0.0.0.0";
  const result = run(value); assert.equal(result.status, 1); assert.match(result.stderr, /PostgreSQL must not publish/); assert.match(result.stderr, /loopback/);
});
test("rejects broad proxy trust or mismatched HTTPS origin", () => {
  const value = config(); value.services.mahjong.environment.TRUSTED_PROXIES = "172.30.251.0/28"; value.services.caddy.environment.APP_DOMAIN = "other.example";
  const result = run(value); assert.equal(result.status, 1); assert.match(result.stderr, /fixed Caddy/); assert.match(result.stderr, /APP_DOMAIN/);
});
test("rejects missing container protections and unreviewed external database overrides", () => {
  const value = config(); value.services.mahjong.read_only = false; value.services.mahjong.environment.DATABASE_URL = "postgres://hidden-credential@example.invalid/database";
  const result = run(value); assert.equal(result.status, 1); assert(!result.stderr.includes("hidden-credential"));
});
