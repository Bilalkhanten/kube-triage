// Read-only check of the GitHub deployments connector against the real API: list calls only.
// Tries public repositories in turn until one has deployments (a repository's deployments can
// disappear), so the check stays meaningful. Usage: [GITHUB_TOKEN=...] node live/github-live.mjs
import { GitHubDeploysConnector } from "../packages/connectors/dist/index.js";
import { checkGithubEvidence } from "./assert-live.mjs";

const repos = (process.env.LIVE_GITHUB_REPOS ?? "vercel/next.js,vercel/vercel,vercel/swr,facebook/docusaurus").split(",");
const token = process.env.GITHUB_TOKEN || undefined;
const scope = { namespace: "live", from: "2000-01-01T00:00:00.000Z", to: new Date(Date.now() + 60_000).toISOString() };

for (const repo of repos) {
  try {
    const connector = new GitHubDeploysConnector({ repo, ...(token ? { token } : {}), maxDeployments: 5 });
    const evidence = await connector.collect(scope);
    if (evidence.length === 0) {
      console.log(`${repo}: no deployments, trying the next repository`);
      continue;
    }
    const failures = checkGithubEvidence(evidence, { token });
    if (failures.length > 0) {
      console.error(`GitHub live check FAILED against ${repo}:\n- ` + failures.join("\n- "));
      process.exit(1);
    }
    console.log(`GitHub live check passed against ${repo}: ${evidence.length} deployments read and validated.`);
    process.exit(0);
  } catch (err) {
    console.error(`GitHub live check FAILED against ${repo}: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
}
console.error("GitHub live check FAILED: none of the repositories had deployments: " + repos.join(", "));
process.exit(1);
