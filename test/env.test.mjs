import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadLocalEnv } from "../server/env.mjs";

test("loads the optional Gemini key from .env without overriding the process environment", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "betterbmd-env-"));
  const envFile = join(directory, ".env");
  const priorKey = process.env.GEMINI_API_KEY;
  context.after(() => {
    if (priorKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = priorKey;
    rmSync(directory, { recursive: true, force: true });
  });

  delete process.env.GEMINI_API_KEY;
  writeFileSync(envFile, "GEMINI_API_KEY=test-only-placeholder\n");
  loadLocalEnv(envFile);
  assert.equal(process.env.GEMINI_API_KEY, "test-only-placeholder");

  process.env.GEMINI_API_KEY = "existing-process-value";
  writeFileSync(envFile, "GEMINI_API_KEY=another-test-placeholder\n");
  loadLocalEnv(envFile);
  assert.equal(process.env.GEMINI_API_KEY, "existing-process-value");
});

test("keeps the sample key blank and the real .env ignored and server-side", () => {
  const example = readFileSync(resolve(".env.example"), "utf8");
  const ignoreRules = readFileSync(resolve(".gitignore"), "utf8").split(/\r?\n/);
  const browserCode = readFileSync(resolve("public/src/app.js"), "utf8");

  assert.match(example, /^GEMINI_API_KEY=$/m);
  assert.ok(ignoreRules.includes(".env"));
  assert.doesNotMatch(browserCode, /GEMINI_API_KEY/);
});
