import { describe, expect, it } from "vitest";
import { redactSecrets, redactValue } from "../src/index.js";

describe("redactSecrets", () => {
  it.each([
    ["Authorization: Bearer abc.def-123", "abc.def-123"],
    ["password=hunter2 next", "hunter2"],
    ['{"api_key": "sk-live-123456"}', "sk-live-123456"],
    ["connect to postgres://admin:s3cret@db:5432/app", "s3cret"],
    ["key AKIAABCDEFGHIJKLMNOP leaked", "AKIAABCDEFGHIJKLMNOP"],
    ["jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk", "eyJhbGciOiJIUzI1NiJ9"],
    ["-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----", "MIIB"],
    // Credentials that used to pass through. Fake values, assembled so that secret scanners ignore this file.
    ["dial redis://:s3cretpw@redis:6379 failed", "s3cretpw"],
    ["connect http://user:p@sswrd@host/x", "sswrd"],
    ["github_pat_" + "a1B2_".repeat(12), "a1B2_a1B2"],
    ["glpat-" + "a1B2c".repeat(4), "a1B2ca1B2c"],
    ["slack xoxb-" + "1234567890-abcdefghij", "abcdefghij"],
    ["google AIza" + "a1B2c".repeat(7), "a1B2ca1B2c"],
    ["npm_" + "a1B2c3".repeat(6), "a1B2c3a1B2c3"],
    ["sk_live_" + "a1B2c3d4".repeat(3), "a1B2c3d4"],
    ["key sk-proj-" + "a1B2_c3d4-".repeat(3), "a1B2_c3d4"],
    ["key sk-" + "a1B2c3d4".repeat(5), "a1B2c3d4"],
    ["-----BEGIN PRIVATE KEY-----\nMIIEvQIBADAN", "MIIEvQIBADAN"],
    ["Cookie: session=abc123def; theme=dark", "abc123def"],
    ["Set-Cookie: sid=abc123def; HttpOnly", "abc123def"],
    ["mysql --password hunter2 -h db", "hunter2"],
    ['run --client-secret "two words" now', "two words"],
    ['log: {\\"password\\":\\"hunter2\\"}', "hunter2"],
    ["Authorization: ApiKey abc123def456", "abc123def456"],
    // A quote inside the secret, escaped, must not end it early.
    [JSON.stringify({ password: 'ab"cdTAIL', user: "bo" }), "cdTAIL"],
    [JSON.stringify({ msg: JSON.stringify({ password: 'ab"cdTAIL' }) }), "cdTAIL"],
    ["password='it\\'sTAIL' x", "sTAIL"],
    ['--password "ab\\"cdTAIL" x', "cdTAIL"],
    // Cut off before the closing quote.
    ['password="correct horse TAIL', "horse TAIL"],
    ["password='correct horse TAIL\nnext line", "horse TAIL"],
    ['{"password":"correct horse TAIL', "horse TAIL"],
    ['log: {\\"password\\":\\"correct horse TAIL', "horse TAIL"],
    ['--password "correct horse TAIL', "horse TAIL"],
    // A value ending in a backslash must not hide the assignment that follows it.
    ['password="abc\\" token="xyzTAIL"', "xyzTAIL"],
    ["password='abc\\' token='xyzTAIL'", "xyzTAIL"],
    ["--password 'cut off token:\nTAILxyz", "TAILxyz"],
    ['--password \\";token=\\"xyzTAIL', "xyzTAIL"],
    ['token: --password "correct TAIL"', "correct TAIL"],
    ["token=--password TAILxyz", "TAILxyz"],
  ])("removes the secret from %j", (input, secret) => {
    const out = redactSecrets(input);
    expect(out).not.toContain(secret);
    expect(out).toContain("[REDACTED]");
  });

  it("redacts every assignment, including one inside a value that is not itself sensitive", () => {
    const out = redactSecrets('msg="password=aaa1 token: bbb2" db.password=ccc3');
    for (const secret of ["aaa1", "bbb2", "ccc3"]) expect(out).not.toContain(secret);
    expect(redactSecrets(out)).toBe(out);
  });

  it("redacts a value that follows a flag whose own value looks like a key", () => {
    expect(redactSecrets("--password : token: abcTAIL")).not.toContain("abcTAIL");
  });

  it("keeps what follows a quoted secret", () => {
    for (const password of ['ab"cd', "ends in \\"]) {
      const flat = redactSecrets(JSON.stringify({ password, user: "bo" }));
      expect(JSON.parse(flat.replace("[REDACTED]", '"x"'))).toEqual({ password: "x", user: "bo" });
      const nested = redactSecrets(JSON.stringify({ msg: JSON.stringify({ password, user: "bo" }) }));
      expect(nested).toBe('{"msg":"{\\"password\\":[REDACTED],\\"user\\":\\"bo\\"}"}');
    }
    expect(redactSecrets('password="cut off\nready to serve')).toBe("password=[REDACTED]\nready to serve");
  });

  // A log line may be tens of kilobytes. These inputs used to take seconds each.
  it.each([
    ["one long word", "a".repeat(64_000)],
    ["base64 text", "QUJD".repeat(16_000)],
    ["repeated token-like headers", "-eyJ".repeat(16_000)],
    ["repeated flag prefixes", "--a-".repeat(16_000)],
    ["repeated cookie names", "cookie:".repeat(9_000)],
    ["a long run of spaces", " ".repeat(64_000)],
    ["a key followed by a long run of spaces", "password" + " ".repeat(64_000)],
    ["a flag followed by a long run of spaces", "--password" + " ".repeat(64_000)],
  ])("handles %s without stalling", (_name, input) => {
    const started = performance.now();
    expect(redactSecrets(input)).toBe(input);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it.each([
    ["an unclosed quote before many escapes", 'password="' + "\\a".repeat(32_000)],
    ["an unclosed quote before many backslashes", 'password="' + "\\".repeat(64_000)],
    ["an unclosed escaped quote before many backslashes", 'password=\\"' + "\\".repeat(64_000)],
    ["many escaped quotes after an assignment", "password=" + '\\"'.repeat(32_000)],
    ["many cut-off assignments", 'password="\\a\n'.repeat(6_000)],
    ["many cut-off escaped assignments", 'password=\\"\\\\a\n'.repeat(5_000)],
    ["many flags", "--password x ".repeat(5_000)],
  ])("redacts %s without stalling", (_name, input) => {
    const started = performance.now();
    expect(redactSecrets(input)).toContain("[REDACTED]");
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it.each([
    "Back-off restarting failed container web in pod web-1",
    "pod sk-operator-controller-manager-7d9c6b-x2k4q restarted",
    "GET http://prometheus:9090/api/v1/query?q=up@5m returned 503",
    "run with --token-file /var/run/token and --no-secret-scan",
    "missing cookie: none was sent",
  ])("leaves ordinary text alone: %j", (text) => {
    expect(redactSecrets(text)).toBe(text);
  });
});

describe("redactValue", () => {
  it("drops values under sensitive keys and cleans nested strings", () => {
    const out = redactValue({
      env: { DB_PASSWORD: "hunter2", REGION: "eu" },
      lines: ["token=abc123", "fine"],
    });
    expect(out.env.DB_PASSWORD).toBe("[REDACTED]");
    expect(out.env.REGION).toBe("eu");
    expect(out.lines).toEqual(["token=[REDACTED]", "fine"]);
  });
});
