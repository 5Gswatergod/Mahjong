import assert from "node:assert/strict";
import test from "node:test";
import { resolveDeploymentImage } from "../resolve-deployment-image.mjs";

const commit = (character) => character.repeat(40);
const run = (number, overrides = {}) => ({
  id: number, run_number: number, status: "completed", conclusion: "success",
  event: "push", head_branch: "main", head_sha: commit("a"),
  head_repository: { full_name: "Example/Mahjong" },
  html_url: `https://github.com/Example/Mahjong/actions/runs/${number}`,
  ...overrides
});
function fixture(pages) {
  const calls = [];
  const github = { rest: { actions: { listWorkflowRuns: async (parameters) => {
    calls.push(parameters);
    return { data: { workflow_runs: pages[parameters.page - 1] ?? [] } };
  } } } };
  return { calls, options: { github, owner: "example", repo: "mahjong", branch: "main" } };
}

test("automatic selection uses the newest successful published build, not an old rerun", async () => {
  const { options, calls } = fixture([[
    run(1, { updated_at: "2026-09-10T00:00:00Z" }),
    run(2, { head_sha: commit("b"), event: "workflow_dispatch", updated_at: "2026-09-09T00:00:00Z" }),
    run(3, { conclusion: "failure" }),
    run(4, { status: "in_progress", conclusion: null })
  ]]);
  assert.deepEqual(await resolveDeploymentImage(options), {
    tag: `sha-${commit("b")}`, commit: commit("b"),
    runUrl: "https://github.com/Example/Mahjong/actions/runs/2"
  });
  assert.equal(calls[0].workflow_id, "publish-image.yml");
  assert.equal(calls[0].branch, "main");
  assert.equal(calls[0].status, "success");
});

test("foreign repositories, other branches, pull requests and invalid commits cannot be selected", async () => {
  const { options } = fixture([[run(1),
    run(2, { head_repository: { full_name: "someone/mahjong" } }),
    run(3, { head_branch: "other" }), run(4, { event: "pull_request" }),
    run(5, { head_sha: "invalid" }), run(6, { head_repository: null })
  ]]);
  assert.equal((await resolveDeploymentImage(options)).runUrl.endsWith("/1"), true);
});

test("manual override selects only a matching successful commit", async () => {
  const { options, calls } = fixture([[run(1), run(2, { head_sha: commit("b") })]]);
  assert.equal((await resolveDeploymentImage({ ...options, requestedTag: ` sha-${commit("a")} ` })).commit, commit("a"));
  assert.equal(calls[0].head_sha, commit("a"));
  await assert.rejects(resolveDeploymentImage({ ...options, requestedTag: `sha-${commit("c")}` }), /No successful/);
});

test("invalid tags and missing branches fail before querying GitHub", async () => {
  const { options, calls } = fixture([]);
  for (const requestedTag of ["latest", "sha-abc", `sha256:${"a".repeat(64)}`, commit("a")]) {
    await assert.rejects(resolveDeploymentImage({ ...options, requestedTag }), /Use sha-/);
  }
  await assert.rejects(resolveDeploymentImage({ ...options, branch: "" }), /Select a branch/);
  assert.equal(calls.length, 0);
});

test("pagination handles reruns that place a newer build on a later page", async () => {
  const { options, calls } = fixture([
    Array.from({ length: 100 }, (_, index) => run(index + 1)),
    [run(101, { head_sha: commit("c") })]
  ]);
  assert.equal((await resolveDeploymentImage(options)).commit, commit("c"));
  assert.equal(calls.length, 2);
});

test("no successful build and GitHub API errors stop selection", async () => {
  const { options } = fixture([]);
  await assert.rejects(resolveDeploymentImage(options), /Complete the publish workflow first/);
  options.github.rest.actions.listWorkflowRuns = async () => { throw new Error("API unavailable"); };
  await assert.rejects(resolveDeploymentImage(options), /API unavailable/);
});
