import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../extensions/subagent/index.ts", import.meta.url), "utf8");
const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");

test("fork-cache is a distinct context mode with fail-closed fallback", () => {
  assert.match(source, /StringEnum\(\["fresh", "fork-current", "fork-cache"\]/);
  assert.match(source, /StringEnum\(\["error", "fresh", "fork-current"\]/);
  assert.match(source, /cacheForkFallback \?\? "error"/);
  assert.match(source, /preflightError: formatCacheDiagnostic\(uniqueReasons\)/);
});

test("fork-cache omits the specialized completion tool and accepts plain text", () => {
  assert.match(source, /config\.contextMode !== "fork-cache"/);
  assert.match(source, /actualContextMode !== "fork-cache"[\s\S]*readSubagentFinishResultFromSession/);
  assert.match(source, /Return a plain-text completion/);
  assert.match(source, /result\.contextMode === "fork-cache"[\s\S]*plainFinalText\.trim\(\)/);
});

test("cache mode surfaces requested and actual mode without persisting prompt text", () => {
  assert.match(source, /requested=\$\{result\.requestedContextMode/);
  assert.match(source, /actual=\$\{result\.actualContextMode/);
  assert.match(source, /unsupported-cli:\$\{name\}/);
  assert.match(source, /systemPromptFingerprint: fingerprint\(systemPrompt\)/);
  assert.doesNotMatch(source, /systemPrompt:\s*systemPrompt/);
});

test("documentation labels cache compatibility as unverified best effort", () => {
  assert.match(readme, /unverified best effort/i);
  assert.match(readme, /not a cache-hit guarantee/i);
  assert.match(readme, /cacheForkFallback/);
});
