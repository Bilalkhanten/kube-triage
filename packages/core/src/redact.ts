const REDACTED = "[REDACTED]";

const SENSITIVE_KEY = /(pass(word|wd)?|secret|token|api[-_]?key|authorization|credential|private[-_]?key)/i;

const VALUE_PATTERNS: RegExp[] = [
  // Authorization header values
  /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi,
  // JSON Web Tokens
  // The header is bounded: unbounded, a long run of "-eyJ" takes quadratic time.
  /\beyJ[A-Za-z0-9_-]{8,2048}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  // AWS access key ids
  /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
  // GitHub tokens
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  // PEM private keys
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  // user:password@host in URLs
  /(?<=:\/\/)[^\s/:@]+:[^\s/@]+(?=@)/g,
];

// key=value, key: value, "key":"value" where the key looks sensitive. The key and what follows it are
// matched separately: one pattern for both rescans a long word from every position, so a single
// large log line could stall the process for seconds.
const WORD = /(?<![\w.-])[\w.-]+/g;
const SENSITIVE_WORD = /pass(?:word|wd)?|secret|token|api[-_]?key|authorization|credential|private[-_]?key/i;
const ASSIGNED_VALUE = /(["']?\s*[:=]\s*(?:(?:Bearer|Basic|Token)\s+)?)("[^"]*"|'[^']*'|[^\s,;&}]+)/iy;

export function redactSecrets(input: string): string {
  let out = input;
  for (const pattern of VALUE_PATTERNS) {
    out = out.replace(pattern, REDACTED);
  }
  return redactAssignments(out);
}

function redactAssignments(input: string): string {
  let out = "";
  let copied = 0;
  const word = new RegExp(WORD);
  const assigned = new RegExp(ASSIGNED_VALUE);
  for (let match = word.exec(input); match; match = word.exec(input)) {
    if (!SENSITIVE_WORD.test(match[0])) continue;
    assigned.lastIndex = word.lastIndex;
    const value = assigned.exec(input);
    if (!value) continue;
    out += input.slice(copied, word.lastIndex) + value[1] + REDACTED;
    copied = word.lastIndex = assigned.lastIndex;
  }
  return out + input.slice(copied);
}

/** Deeply redacts strings; values under sensitive-looking keys are dropped entirely. */
export function redactValue<T>(value: T): T {
  return redactInner(value) as T;
}

function redactInner(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactInner);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY.test(k) ? REDACTED : redactInner(v);
    }
    return out;
  }
  return value;
}
