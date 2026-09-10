// Only the empty, isolated validation stack. Trust its CA with NODE_EXTRA_CA_CERTS.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { io } from "socket.io-client";
const url = "https://localhost:44333";
const clients = [];
const request = (path, options = {}) => fetch(`${url}${path}`, { ...options, signal: AbortSignal.timeout(10_000) });
const cookie = (response) => response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
const report = { timestamp: new Date().toISOString(), target: url };
const post = async (path, token, body = {}) => {
  const response = await request(path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  assert.equal(response.status, 200, path); return response.json();
};
const connect = async (identity, roomCode, spectator) => {
  const socket = io(url, { transports: ["websocket"], family: 4, reconnection: false, extraHeaders: { Origin: url }, auth: { token: identity.token, roomCode, spectator } });
  clients.push(socket);
  await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("connect_error", reject); });
  return socket;
};
try {
  const csrfResponse = await request("/api/admin/session");
  assert(csrfResponse.headers.getSetCookie().every((value) => /Secure/i.test(value) && /HttpOnly/i.test(value) && /SameSite=Strict/i.test(value)));
  const csrf = await csrfResponse.json();
  const headers = { cookie: cookie(csrfResponse), "content-type": "application/json" };
  const denied = await request("/api/admin/session", { method: "POST", headers, body: JSON.stringify({ password: "local-validation-only" }) });
  assert.equal(denied.status, 403);
  const login = await request("/api/admin/session", { method: "POST", headers: { ...headers, "x-csrf-token": csrf.csrfToken }, body: JSON.stringify({ password: "local-validation-only" }) });
  assert.equal(login.status, 200);
  assert(login.headers.getSetCookie().every((value) => /Secure/i.test(value) && /HttpOnly/i.test(value)));
  const adminHeaders = { cookie: `${headers.cookie}; ${cookie(login)}` };
  const dashboard = await (await request("/api/admin/dashboard", { headers: adminHeaders })).json();
  assert.equal(dashboard.totals.rooms, 0, "Refusing a nonempty target");
  assert.equal(dashboard.runtime.sessions, 0, "Refusing a nonempty target");
  report.secureCookiesAndCsrf = true;
  for (const path of ["/api/admin/session", "/api/admin/dashboard", "/ready"]) {
    const response = await request(path, { headers: adminHeaders });
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("strict-transport-security"), "max-age=31536000");
    assert(response.headers.get("content-security-policy").includes("frame-ancestors 'none'"));
  }
  const privatePage = await request("/admin", { headers: { accept: "text/html" } });
  assert.equal(privatePage.headers.get("x-robots-tag"), "noindex, nofollow");
  const home = await request("/", { headers: { accept: "text/html" } });
  assert.equal(home.headers.get("x-robots-tag"), null);
  const html = await home.text();
  const assetPath = /src="(\/assets\/index-[^"]+\.js)"/.exec(html)?.[1];
  assert(assetPath);
  assert((await request(assetPath)).headers.get("cache-control").includes("immutable"));
  report.headersCacheAndSeo = true;
  const identities = [];
  for (let table = 0; table < 20; table++) {
    const host = await post("/api/auth/guest");
    const room = await post("/api/rooms", host.token);
    for (let seat = 0; seat < 5; seat++) {
      const identity = seat ? await post("/api/auth/guest") : host;
      identities.push({ identity, code: room.code, spectator: seat !== 0 });
      await connect(identity, room.code, seat !== 0);
    }
  }
  clients.forEach((client) => client.disconnect());
  clients.length = 0;
  await Promise.all(identities.map(({ identity, code, spectator }) => connect(identity, code, spectator)));
  report.concurrentReconnections = clients.length;
  assert.equal(clients.length, 100);
  const badOrigin = io(url, { transports: ["websocket"], family: 4, reconnection: false, extraHeaders: { Origin: "https://untrusted.example" }, auth: { token: identities[0].identity.token, roomCode: identities[0].code } });
  clients.push(badOrigin);
  await new Promise((resolve, reject) => { badOrigin.once("connect_error", resolve); badOrigin.once("connect", () => reject(new Error("Bad Origin connected"))); });
  report.websocketOriginRejected = true;
  // 100 guests exist. Changing spoofed XFF must not evade the 120/minute peer quota.
  let limited = 0;
  for (let index = 0; index < 25; index++) {
    const response = await request("/api/auth/guest", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${index + 1}` }, body: "{}" });
    if (response.status === 429) limited++;
    else assert.equal(response.status, 200);
  }
  assert.equal(limited, 5);
  report.spoofedForwardingCannotEvadeRateLimit = true;
  report.passed = true;
} finally { clients.forEach((client) => client.disconnect()); }
await writeFile("docs/proxy-verification.json", JSON.stringify(report, null, 2));
console.log(report);
