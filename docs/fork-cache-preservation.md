# Plan: cache-preserving fork mode for pi-ultra-subagents

## Goal

Fork `liangxiao777/pi-ultra-subagents` and add a context mode that preserves the parent provider-request prefix as closely as Pi permits. Keep the existing specialized mode for users who prefer agent-specific tools, models, and structured completion.

## Current behavior

`fork-current` copies a stable prefix of the parent session JSONL into a temporary child session. It then changes the child request by registering `subagent_finish`, selecting the agent tool allowlist, adding tool prompt guidance, and optionally selecting the agent model. The copied conversation is accurate, but these changes prevent exact provider-prefix reuse.

## Proposed modes

- `fresh`: Preserve the current isolated-child behavior.
- `fork-current`: Preserve the current behavior and compatibility. Document it as a specialized session fork, not an exact cache fork.
- `fork-cache`: Copy the stable parent session prefix and reproduce the parent model, thinking level, active tools, tool order, system prompt inputs, working directory, and extension/resource environment. Append the agent role and task after the inherited prefix.

`fork-cache` means fingerprint-verified best-effort compatibility, not a guaranteed cache hit or proof that unobservable provider behavior is identical. Do not silently fall back when compatibility cannot be established. Return a clear error unless the caller explicitly enables fallback to `fresh` or `fork-current`.

## Design

### 1. Create the fork and baseline branch

1. Fork `liangxiao777/pi-ultra-subagents` under the user's GitHub account.
2. Clone the fork locally.
3. Add the upstream remote.
4. Create `feat/fork-cache-preservation` from upstream `main`.
5. Record the upstream commit and npm version used as the baseline.

### 2. Separate child runtime profiles

Split the temporary child extension into two profiles.

`specialized` profile, used by `fresh` and `fork-current`:

- Register and activate `subagent_finish`.
- Apply the agent tool allowlist.
- Apply an agent model override when configured.
- Keep structured completion and existing merge behavior.

`cache-preserving` profile, used by `fork-cache`:

- Do not register `subagent_finish`.
- Reproduce the parent's active tools and ordering; do not apply the agent tool allowlist.
- Reproduce the parent provider/model and thinking level; do not apply agent overrides.
- Do not add tool snippets or tool guidelines.
- Inject only a child-only message containing the agent role and delegated task.
- Treat the child's final assistant text as a valid plain-text completion, not an `unstructured` protocol violation.

Loading the cache-preserving helper extension must not modify provider-visible system instructions, tools, headers, or request options before the inherited messages.

### 3. Capture the parent runtime contract

At delegation time, capture:

- provider and model identity from `ctx.model`;
- effective thinking level from `ctx.thinkingLevel`;
- ordered active tool names from `pi.getActiveTools()`;
- hashes of provider-visible tool definitions from `pi.getAllTools()`;
- hashes of `ctx.getSystemPromptOptions()` components and the effective prompt from `ctx.getSystemPrompt()`;
- current working directory;
- active session file and stable leaf;
- prefix-affecting CLI state, including explicit extensions, extension disabling, tool selection, system/append prompt inputs, model scoping, and resource flags;
- relevant provider payload transformations that can be observed safely.

Do not serialize `ctx.getSystemPromptOptions()` verbatim: Pi documents that it may contain complete context-file contents. Pass only the minimum values needed to reproduce the runtime and salted or keyed hashes needed for comparison. Never write credentials, provider authentication, complete context files, or complete provider payloads to temporary files.

### 4. Start a cache-preserving child

1. Copy the stable session prefix using the existing JSONL byte-copy approach.
2. Remove the unresolved parent `subagent` tool-call turn as the current implementation does.
3. Require the child working directory to equal the parent working directory. Reject a different requested `cwd` in `fork-cache`.
4. Start the child with the copied session and explicit `--model` and `--thinking` arguments captured from the parent. Do not rely on session restoration for these values.
5. Reapply every reproducible prefix-affecting parent CLI/resource setting, including explicit extension and tool-selection flags. If a setting cannot be reproduced or validated, fail closed.
6. Activate the parent's tools in the same order and compare their schemas by hash. This includes extension tools such as the parent-side `subagent` tool.
7. Verify the child system prompt and resource-component hashes before injecting child instructions.
8. Append the role and task as a hidden child-only message.
9. Send a short RPC prompt that starts the delegated turn.
10. Capture the final assistant response without requiring a completion tool. Add a cache-mode result path that reports a normal plain-text completion rather than routing through the existing `ensureSubagentResult()` warning.

If the selected agent requests a different model, tool set, or `cwd`, ignore model/tool overrides, reject a different `cwd`, and report these decisions in result metadata. Specialized modes continue to honor their existing overrides.

### 5. Prove the compatibility gate can abort safely

Implement this as a feasibility spike before the feature:

1. Test whether throwing from a last-loaded `before_agent_start` handler reliably rejects the RPC prompt before any provider request.
2. Test whether throwing from a last-loaded `before_provider_request` handler reliably prevents network transmission.
3. Verify how the child error appears on RPC stdout/stderr and map it to a stable parent error.

If Pi cannot provide a deterministic pre-send abort path, do not ship a mode that claims verified compatibility. Either contribute the required cancellation API to Pi or limit the feature to explicitly labeled, unverified best effort.

With a proven abort path, perform two gates:

- **Parent pre-spawn gate:** reject known model, thinking, cwd, CLI/resource, tool, and session incompatibilities before spawning.
- **Child pre-request gate:** in the last-loaded helper hook, compare provider/model identity, thinking configuration, ordered tool/schema hashes, effective system-prompt hash, resource hashes, and provider-prefix payload fingerprint. Throw before transmission on mismatch.

Map a gate failure to `cache_fork_unavailable` with non-sensitive mismatched field names. Because later or stateful extensions can still be unobservable, report successful checks as `verified-best-effort`, not guaranteed exactness. Redact message content, credentials, and headers from all diagnostics.

### 6. Extend the public interface

Add:

```ts
contextMode: "fresh" | "fork-current" | "fork-cache"
cacheForkFallback?: "error" | "fresh" | "fork-current"
```

Default `cacheForkFallback` to `error`.

Add result metadata:

```ts
requestedContextMode
actualContextMode
cacheCompatibility: "verified-best-effort" | "incompatible" | "unverified"
cacheCompatibilityReasons: string[]
parentPrefixFingerprint?: string
childPrefixFingerprint?: string
```

Fingerprints must be one-way hashes of canonicalized, non-secret prefix structure and must not expose prompt contents.

### 7. Update interactive behavior

For `$agent`, present these choices:

- Fresh isolated session
- Specialized fork
- Cache-preserving fork (verified best effort)

Show the actual mode and compatibility status in the embedded session header. Do not describe `fork-current` as byte-for-byte provider-cache safe.

### 8. Tests

Add unit tests for:

- stable session-prefix extraction;
- removal of the in-flight delegation turn;
- cache mode rejecting model or thinking differences;
- cache mode rejecting tool name, order, or schema differences;
- cache mode rejecting system-prompt, resource, CLI-state, or cwd differences;
- cache mode ignoring agent model/tool overrides only when documented;
- both abort hooks preventing provider transmission on mismatch;
- fallback behavior and correct requested-versus-actual mode metadata, including legacy `fork-current` fallback to `fresh`;
- metadata and redaction;
- valid plain-text completion in cache mode without an `unstructured` warning;
- existing structured completion in specialized modes.

Add integration tests using a mock provider that records the serialized request. Assert that:

1. The child request prefix through the inherited parent messages is structurally identical to the parent prefix in `fork-cache`.
2. Agent instructions and task appear only after that prefix.
3. `fork-current` remains backward compatible.
4. Fresh mode has no inherited parent turns.

Add opt-in live-provider smoke tests for OpenAI and Anthropic that inspect reported cache-read usage when prompts exceed provider caching thresholds. Treat usage as supporting evidence, not the deterministic acceptance test.

### 9. Documentation

Document the distinction between:

- copying session history;
- preserving the provider request prefix;
- receiving a provider cache hit.

State that a cache hit still depends on the provider, account/project, model, cache lifetime, prompt length, and provider policy. Avoid guaranteeing a hit.

Update README examples and migration notes. Keep `fork-current` behavior compatible for existing callers.

### 10. Delivery

1. Run formatting, type checks, unit tests, and integration tests.
2. Perform fresh, specialized-fork, and cache-preserving-fork smoke tests.
3. Inspect the final diff for temporary-file cleanup, credential handling, and fallback correctness.
4. Push the feature branch to the fork.
5. Open a draft pull request against the fork first.
6. After validation, optionally open an upstream pull request with the cache claims corrected.

## Acceptance criteria

- Existing `fresh` and `fork-current` calls remain compatible.
- `fork-cache` never claims verified compatibility after a detected prefix-affecting mismatch.
- Cache mode does not register `subagent_finish`, apply agent model/tool overrides, or accept a different working directory.
- Cache mode reproduces and validates parent tools rather than introducing a child-specific tool set.
- Cache mode appends role/task instructions after the inherited prefix.
- Plain-text cache-mode completion is treated as valid and does not pass through the legacy missing-`subagent_finish` warning.
- A tested hook aborts the child before network transmission when the final prefix check fails.
- Deterministic mock-provider tests prove prefix equivalence through the inherited messages.
- Temporary files are permission-restricted and cleaned up.
- No credentials or complete prompt text appear in diagnostics or fingerprints.
- Documentation distinguishes best-effort cache compatibility from a guaranteed provider cache hit.

## Open implementation questions

- Whether throwing from `before_agent_start` and `before_provider_request` reliably prevents provider transmission; this is a blocking feasibility test.
- Which parent CLI/resource flags can be captured and reproduced through supported Pi APIs rather than parsing `process.argv`.
- Whether all loaded extensions behave identically in a child process with `PI_SUBAGENT=1`; any observed divergence must fail the compatibility gate.
- Whether provider-level prefix fingerprints can be compared without retaining sensitive prompt content.
- Whether Pi core needs a first-class provider-request cancellation or fork-runtime snapshot API for stronger guarantees.
