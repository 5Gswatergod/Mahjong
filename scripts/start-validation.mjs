import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
const exec = promisify(execFile);
const args = ["compose", "-f", "deploy/docker-compose.validation.yml"];
await exec("docker", [...args, "up", "-d", "--wait", "--wait-timeout", "90"]);
await mkdir(".performance", { recursive: true });
let certificate;
for (let attempt = 0; attempt < 60; attempt++) {
  try { certificate = (await exec("docker", [...args, "exec", "-T", "caddy", "cat", "/data/caddy/pki/authorities/local/root.crt"])).stdout; break; }
  catch { await new Promise((resolve) => setTimeout(resolve, 500)); }
}
if (!certificate?.includes("BEGIN CERTIFICATE")) throw new Error("Validation CA is unavailable");
await writeFile(".performance/validation-root.crt", certificate);
console.log("Isolated validation stack ready at https://localhost:44333; CA exported to .performance/validation-root.crt");
