// Select only published builds from this repository and the requested branch.
export async function resolveDeploymentImage({ github, owner, repo, branch, requestedTag = "" }) {
  const tag = requestedTag.trim();
  if (tag && !/^sha-[0-9a-f]{40}$/.test(tag)) throw new Error("Use sha-<40-character-commit>, or leave image_tag blank for automatic selection.");
  if (!branch) throw new Error("Select a branch to deploy.");
  const expectedRepository = `${owner}/${repo}`.toLowerCase();
  const candidates = [];
  for (let page = 1; page <= 10; page++) {
    const { data } = await github.rest.actions.listWorkflowRuns({
      owner, repo, workflow_id: "publish-image.yml", branch,
      status: "success", per_page: 100, page,
      ...(tag ? { head_sha: tag.slice(4) } : {})
    });
    const runs = data.workflow_runs;
    candidates.push(...runs.filter((run) =>
      run.status === "completed" && run.conclusion === "success" &&
      ["push", "workflow_dispatch"].includes(run.event) &&
      run.head_branch === branch &&
      run.head_repository?.full_name?.toLowerCase() === expectedRepository &&
      /^[0-9a-f]{40}$/.test(run.head_sha) &&
      (!tag || run.head_sha === tag.slice(4))
    ));
    if (runs.length < 100) break;
  }
  candidates.sort((a, b) => b.run_number - a.run_number || b.id - a.id);
  const run = candidates[0];
  if (!run) throw new Error("No successful Publish Docker Image run matches this branch and tag. Complete the publish workflow first.");
  return { tag: `sha-${run.head_sha}`, commit: run.head_sha, runUrl: run.html_url };
}
