// Checks for the live-service runs (live/loki-live.mjs, live/github-live.mjs). Pure functions, so
// they are unit-tested without any service; the real verification is the `live-services` CI job.

export const LOKI_LIVE = {
  namespace: "live",
  pod: "api-7d9f6-abcde",
  /** The pod whose lines must never show up: wrong shape for the scope. */
  otherPod: "worker-5c8d4-zzzzz",
  secret: "live-not-a-real-secret",
  errorCount: 3,
};

/** @returns {string[]} failures; empty when the Loki evidence is as expected. */
export function checkLokiEvidence(evidence, { service } = {}) {
  const failures = [];
  const list = Array.isArray(evidence) ? evidence : [];
  const json = JSON.stringify(list);
  if (json.includes(LOKI_LIVE.secret)) failures.push("a secret from the pushed log lines reached the evidence");
  if (service === undefined || service === "api") {
    const about = list.filter((e) => e.subject?.name === LOKI_LIVE.pod);
    if (about.length === 0) failures.push(`no evidence about pod ${LOKI_LIVE.pod}`);
    else {
      const counted = about.find((e) => e.data?.count === LOKI_LIVE.errorCount);
      if (!counted) failures.push(`no evidence for ${LOKI_LIVE.pod} grouped ${LOKI_LIVE.errorCount} repeated lines into one (counts: ${about.map((e) => e.data?.count).join(", ")})`);
    }
    if (!about.some((e) => /token=\[REDACTED\]/.test(e.summary ?? ""))) failures.push("the line carrying a secret was not reported with the secret redacted");
    if (service === "api" && list.some((e) => e.subject?.name === LOKI_LIVE.otherPod)) {
      failures.push(`scoping to service "api" still returned evidence about ${LOKI_LIVE.otherPod}`);
    }
  }
  if (service === "nonexistent" && list.length > 0) failures.push(`scoping to an unknown service returned ${list.length} items`);
  for (const e of list) {
    if (e.source !== "loki") failures.push(`evidence ${e.id} has source ${e.source}, expected loki`);
    if (/healthy request served/.test(e.summary ?? "")) failures.push("a non-error line was reported as evidence");
  }
  return failures;
}

/** @returns {string[]} failures; empty when the GitHub evidence looks like real deployments. */
export function checkGithubEvidence(evidence, { token } = {}) {
  const failures = [];
  const list = Array.isArray(evidence) ? evidence : [];
  if (list.length === 0) failures.push("no deployment evidence came back");
  const ids = new Set();
  for (const e of list) {
    if (ids.has(e.id)) failures.push(`duplicate evidence id ${e.id}`);
    ids.add(e.id);
    if (e.source !== "github-deploys" || e.kind !== "github.deployment") failures.push(`unexpected source/kind on ${e.id}`);
    if (!Number.isFinite(Date.parse(e.observedAt))) failures.push(`${e.id} has no valid time`);
    if (!/^[0-9a-f]{40}$/.test(e.data?.sha ?? "")) failures.push(`${e.id} has no full commit sha`);
    if (typeof e.data?.state !== "string") failures.push(`${e.id} has no state`);
  }
  if (token && JSON.stringify(list).includes(token)) failures.push("the API token reached the evidence");
  return failures;
}
