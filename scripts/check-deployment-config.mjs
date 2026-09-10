// Read resolved Compose JSON from stdin. Never echo passwords or connection strings.
import { isIP } from "node:net";
let input = "";
for await (const chunk of process.stdin) {
  input += chunk;
  if (input.length > 2_000_000) throw new Error("Compose configuration is too large");
}
const config = JSON.parse(input);
const app = config.services?.mahjong, proxy = config.services?.caddy, database = config.services?.postgres;
const errors = [];
const require = (condition, message) => { if (!condition) errors.push(message); };
const env = app?.environment ?? {}, proxyEnv = proxy?.environment ?? {};
const passwordOk = (value) => typeof value === "string" && value.length >= 24 && !/replace[-_ ]with|example|local-validation|changeme/i.test(value);
require(passwordOk(env.POSTGRES_PASSWORD), "POSTGRES_PASSWORD requires at least 24 characters and must not be an example value.");
const adminPassword = env.ADMIN_PASSWORD ?? "";
require(typeof adminPassword === "string" && adminPassword.length <= 256 && adminPassword !== "replace-with-a-long-random-admin-password", "ADMIN_PASSWORD must be your custom dashboard password (up to 256 characters), or empty to disable administration. Replace the example placeholder.");
require(!env.DATABASE_URL, "This Compose deployment expects its isolated PostgreSQL service; review external DATABASE_URL separately.");
try {
  const origin = new URL(env.WEB_ORIGIN);
  require(origin.protocol === "https:" && origin.origin === env.WEB_ORIGIN, "WEB_ORIGIN must be an HTTPS origin without path or credentials.");
  require(proxyEnv.APP_DOMAIN === origin.host, "APP_DOMAIN must match WEB_ORIGIN.");
} catch { errors.push("WEB_ORIGIN is invalid."); }
const proxyIp = proxy?.networks?.proxy?.ipv4_address;
require(isIP(proxyIp ?? "") === 4 && env.TRUSTED_PROXIES === proxyIp, "Trust only the fixed Caddy address on the proxy network.");
require(app?.networks?.proxy?.ipv4_address !== proxyIp, "Application and Caddy must use different addresses.");
require(Object.hasOwn(database?.networks ?? {}, "database") && Object.keys(database?.networks ?? {}).length === 1 && config.networks?.database?.internal === true, "PostgreSQL must only join the internal database network.");
require(!database?.ports?.length, "PostgreSQL must not publish a host port.");
require(app?.ports?.every((port) => port.host_ip === "127.0.0.1"), "Application host ports must bind only to loopback.");
require(app?.read_only === true && app?.cap_drop?.includes("ALL"), "Application requires a read-only root filesystem and cap_drop ALL.");
require(app?.security_opt?.some((value) => value === "no-new-privileges:true" || value === "no-new-privileges"), "Application requires no-new-privileges.");
if (errors.length) { console.error(errors.join("\n")); process.exitCode = 1; }
else console.log("Deployment configuration checks passed. No secret values were printed.");
