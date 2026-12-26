/**
 * What it means for a name to belong to a service, shared by the connectors so that they agree:
 * the service's own name, or one that continues with a dash (`checkout-7d9f-x2k`). A bare prefix is
 * not enough, or `api` would take in `apiserver`.
 */
export function isServiceName(name: string, service: string): boolean {
  return name === service || name.startsWith(`${service}-`);
}

/** The same rule as a regular expression for PromQL and LogQL label matchers, which are anchored. */
export function serviceNamePattern(service: string): string {
  return `${service.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(-.*)?`;
}
