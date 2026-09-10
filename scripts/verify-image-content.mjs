import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";

const source = `
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const files = [];
function visit(directory) {
  if (fs.statSync(directory).isFile()) {
    files.push([directory.replaceAll('\\\\', '/'), crypto.createHash('sha256').update(fs.readFileSync(directory)).digest('hex')]);
    return;
  }
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, item.name);
    if (item.isDirectory()) visit(file);
    else files.push([file.replaceAll('\\\\', '/'), crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]);
  }
}
for (const directory of ['apps/server/dist', 'apps/web/dist', 'packages/shared/dist', 'packages/game-core/dist', 'scripts/event-retention.mjs', 'scripts/check-deployment-config.mjs']) visit(directory);
process.stdout.write(JSON.stringify(files.sort((a, b) => a[0].localeCompare(b[0]))));
`;
const exec = promisify(execFile);
const host = JSON.parse((await exec(process.execPath, ["-e", source])).stdout);
const image = JSON.parse((await exec("docker", ["run", "--rm", "--entrypoint", "node", "mahjong:optimization-check", "-e", source])).stdout);
const hostFiles = new Map(host), imageFiles = new Map(image);
const differences = [...new Set([...hostFiles.keys(), ...imageFiles.keys()])].filter((file) => hostFiles.get(file) !== imageFiles.get(file));
assert(differences.length === 0, `Image contents differ from local build: ${differences.join(", ")}`);
await writeFile("docs/build-verification.json", JSON.stringify({ timestamp: new Date().toISOString(), matchedFiles: host.length, passed: true }, null, 2));
console.log(`Verified ${host.length} identical built files in local workspace and Docker image.`);
