const REDACTED = "[REDACTED]";

// A quoted secret. The plain reading stops at the next quote.
const PLAIN_QUOTED = String.raw`"[^"]*"|'[^']*'`;
// The same for a string that was escaped into another: \\"x\\".
const ESCAPED_QUOTED = String.raw`\\"[^"]*\\"`;

// The longer reading, tried in this order:
// 1. With backslash escapes, so that an escaped quote does not end it early. Taken only when what follows
//    the closing quote looks like the end of a value.
// 2. As the plain reading.
// 3. Cut off before the closing quote: the rest of the line.
// Each repetition starts with a backslash, which the runs between cannot match, so none backtracks badly.
const END_OF_VALUE = String.raw`(?=$|[\s,;&}\])>|<.:"'])`;
const FULL_QUOTED = [
  // The same string escaped once more into another: \"ab\\\"cd\"
  String.raw`\\"[^"\\]*(?:(?:\\\\(?:\\\\|\\"|[^"\\])|\\[^"\\])[^"\\]*)*\\"${END_OF_VALUE}`,
  String.raw`"[^"\\]*(?:\\[\s\S][^"\\]*)*"${END_OF_VALUE}`,
  String.raw`'[^'\\]*(?:\\[\s\S][^'\\]*)*'${END_OF_VALUE}`,
  ESCAPED_QUOTED,
  PLAIN_QUOTED,
  String.raw`(?:\\"|["'])[^\r\n]*`,
].join("|");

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
  // GitHub fine-grained, GitLab, Slack, Google, npm, Stripe and LLM provider keys
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[A-Za-z0-9_-]{35}/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\b[sr]k_live_[A-Za-z0-9]{16,}/g,
  /\bsk-(?:(?:proj|svcacct|ant-api\d\d)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{32,})/g,
  // PEM private keys. One cut off before its END line is redacted to the end of the text.
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // user:password@host in URLs. The user may be empty (redis://:password@host) and the password may hold "@".
  /(?<=:\/\/)[^\s/:@]*:[^\s/@]+(?:@[^\s/@"'?#,]*)*(?=@)/g,
];

// Here the first group is kept and only what follows it is redacted. This matches forwards: a lookbehind
// across spaces rescans a long run of them from every position.
// Cookie and Set-Cookie headers. A cookie name cannot hold ":", which also stops it running into the
// next "cookie:" of a long line and rescanning the rest each time.
const COOKIE = /(cookie["']?[ \t]*:[ \t]*["']?)[^\s"';=:,]+=[^\r\n"']*/gi;

// Command-line flags such as --password hunter2
const flagPattern = (quoted: string) =>
  new RegExp(String.raw`((?<![\w-])--(?:[\w-]*-)?(?:password|passwd|secret|token|api-?key)[ \t]+)(?!-)(?:${quoted}|[^\s"';]+)`, "gi");

// key=value, key: value, "key":"value" where the key looks sensitive. The key and what follows it are
// matched separately: one pattern for both rescans a long word from every position, so a single
// large log line could stall the process for seconds.
const WORD = /(?<![\w.-])[\w.-]+/g;
const SENSITIVE_WORD = /pass(?:word|wd)?|secret|token|api[-_]?key|authorization|credential|private[-_]?key/i;
// The backslashes allow for JSON that was escaped into a string: {\\"password\\":\\"x\\"}.
const assignedPattern = (quoted: string) =>
  new RegExp(String.raw`(\\?["']?\s*[:=]\s*(?:(?:Bearer|Basic|Token|ApiKey)\s+)?)(${quoted}|[^\s,;&}]+)`, "iy");

// Both readings of a quoted value are applied, and whatever either finds is redacted.
const READINGS = [
  { flag: flagPattern(PLAIN_QUOTED), assigned: assignedPattern(`${ESCAPED_QUOTED}|${PLAIN_QUOTED}`) },
  { flag: flagPattern(FULL_QUOTED), assigned: assignedPattern(FULL_QUOTED) },
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const pattern of VALUE_PATTERNS) {
    out = out.replace(pattern, REDACTED);
  }
  out = out.replace(COOKIE, `$1${REDACTED}`);
  return redactNamedValues(out);
}

/** Start and end of a value to remove. */
type Span = [number, number];

/**
 * Redacts the values of sensitive flags and assignments. Rules collect spans and nothing is replaced
 * until all have run, so a longer reading can only add to what the plain one finds.
 */
function redactNamedValues(input: string): string {
  const spans: Span[] = [];
  // Assignments are looked for with the plain flag values masked: in "--password : token: x" the
  // password flag's value would otherwise be read as the name "token" and hide what follows it.
  let masked = input;
  for (const [reading, { flag }] of READINGS.entries()) {
    for (const match of input.matchAll(flag)) {
      const start = match.index + (match[1] as string).length;
      const end = match.index + match[0].length;
      spans.push([start, end]);
      if (reading === 0) masked = masked.slice(0, start) + "#".repeat(end - start) + masked.slice(end);
    }
  }
  for (const { assigned } of READINGS) findAssigned(masked, assigned, spans);
  spans.sort((a, b) => a[0] - b[0]);

  let out = "";
  let copied = 0;
  for (const [start, end] of spans) {
    // A span that overlaps the one before it only extends it.
    if (start >= copied) out += input.slice(copied, start) + REDACTED;
    copied = Math.max(copied, end);
  }
  return out + input.slice(copied);
}

function findAssigned(input: string, pattern: RegExp, spans: Span[]): void {
  const word = new RegExp(WORD);
  const assigned = new RegExp(pattern);
  for (let match = word.exec(input); match; match = word.exec(input)) {
    if (!SENSITIVE_WORD.test(match[0])) continue;
    assigned.lastIndex = word.lastIndex;
    const value = assigned.exec(input);
    if (!value) continue;
    spans.push([word.lastIndex + (value[1] as string).length, assigned.lastIndex]);
    word.lastIndex = assigned.lastIndex;
  }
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
