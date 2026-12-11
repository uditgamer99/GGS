import { test } from "node:test";
import assert from "node:assert/strict";
import { redact, redactDeep } from "../../src/core/redact.ts";
import { Logger } from "../../src/core/logger.ts";

test("redact removes common API keys, bearer tokens and JWTs", () => {
  const input = [
    "openai sk-live-1234567890abcdef",
    "google AIzaSyD-abcdefghijklmnopqrstuv",
    "anthropic sk-ant-api03-abcdefghijklmnopqrstuv",
    "github ghp_1234567890abcdef",
    "aws AKIAABCDEFGHIJKLMNOP",
    "Bearer abcdefghijklmnopqrstuvwxyz",
    "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345",
  ].join(" ");

  const output = redact(input);

  for (const secret of [
    "sk-live-1234567890abcdef",
    "AIzaSyD-abcdefghijklmnopqrstuv",
    "sk-ant-api03-abcdefghijklmnopqrstuv",
    "ghp_1234567890abcdef",
    "AKIAABCDEFGHIJKLMNOP",
    "abcdefghijklmnopqrstuvwxyz",
    "eyJhbGciOiJIUzI1NiJ9",
  ]) {
    assert.ok(!output.includes(secret), `redact leaked ${secret}`);
  }
});

test("redact removes secrets from URL query parameters and basic auth URLs", () => {
  const input =
    "GET https://generativelanguage.test/v1beta/models/x:generateContent?key=AIzaSyD-querysecret123456789&model=x " +
    "https://api.test/v1?api_key=secretvalue123&access_token=tok_abcdef123456 " +
    "https://user:supersecret@example.test/path";

  const output = redact(input);

  assert.ok(!output.includes("AIzaSyD-querysecret123456789"));
  assert.ok(!output.includes("secretvalue123"));
  assert.ok(!output.includes("tok_abcdef123456"));
  assert.ok(!output.includes("supersecret"));
  assert.match(output, /model=x/);
});

test("redact removes password, token and key assignments", () => {
  const output = redact(
    'password: "hunter2pass" apiKey=secret12345 client_secret=shhh1234 token: tok_live_9999',
  );

  assert.ok(!output.includes("hunter2pass"));
  assert.ok(!output.includes("secret12345"));
  assert.ok(!output.includes("shhh1234"));
  assert.ok(!output.includes("tok_live_9999"));
});

test("redactDeep removes nested credentials without dropping safe data", () => {
  const output = redactDeep({
    apiKey: "secret12345",
    nested: {
      password: "hunter2pass",
      token: "tok_abcdef123456",
      safe: "keep sk-live-1234567890abcdef",
      list: [{ client_secret: "shhh1234" }, "plain text"],
    },
    ok: true,
    count: 3,
  });

  assert.equal(output.apiKey, "***REDACTED***");
  assert.equal(output.nested.password, "***REDACTED***");
  assert.equal(output.nested.token, "***REDACTED***");
  assert.deepEqual(output.nested.list[0], { client_secret: "***REDACTED***" });
  assert.equal(output.nested.list[1], "plain text");
  assert.ok(!output.nested.safe.includes("sk-live-1234567890abcdef"));
  assert.equal(output.ok, true);
  assert.equal(output.count, 3);
});

test("logger output never contains credentials", () => {
  const lines: string[] = [];
  const logger = new Logger("debug", (line) => lines.push(line));

  logger.error("request failed with AIzaSyD-abcdefghijklmnopqrstuv", {
    authorization: "Bearer abcdefghijklmnopqrstuvwxyz",
    nested: { apiKey: "secret12345" },
  });

  const output = lines.join("\n");
  assert.ok(!output.includes("AIzaSyD-abcdefghijklmnopqrstuv"));
  assert.ok(!output.includes("abcdefghijklmnopqrstuvwxyz"));
  assert.ok(!output.includes("secret12345"));
});
