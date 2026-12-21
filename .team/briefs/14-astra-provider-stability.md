# 14 Astra: Sağlayıcı kararlılığı

## Context
Project: Özgürce İzle (Tauri v2; Rust backend `src-tauri/src`). Read `.team/PLAN-TV.md` first.
- The aggregator (`src-tauri/src/aggregator.rs`) fans requests out to 43 provider modules in `src-tauri/src/providers/`. It uses join_all with per-call timeouts: SEARCH_TIMEOUT, POPULAR_TIMEOUT, EXTRACT_TIMEOUT, FILL_TIMEOUT.
- `health.rs` tracks provider health; `sites.rs` refreshes site domains; `net.rs` holds the HTTP client.
- The user reports that providers are unstable on TV. Examples:
  - a source that fails or hangs delays the whole screen;
  - a dead domain keeps being tried;
  - stream extraction sometimes fails where a retry or the next source would work;
  - search for "sintel" returned 0 items from the hosted API while popular returned 1310.

## Your task
Make provider calls fast-failing, self-healing and well ordered, without changing the public command/API shapes.
1. **Circuit breaker per provider** (in health.rs or a new `src-tauri/src/breaker.rs`).
   - After N consecutive failures or timeouts, skip the provider for a cool-down, using exponential backoff up to about 10 minutes.
   - A half-open probe follows the cool-down; success resets.
   - "Found nothing" is not a failure. Timeouts and HTTP/parse errors are.
2. **Progressive results.**
   - search/popular return once enough fast providers answered, or at a soft deadline. Slow ones must not hold the response to the full timeout.
   - Late results are cached for the next call.
   - Keep the existing caches (3-minute search cache, stale-popular fallback).
3. **Stream extraction.**
   - Order alternates by recent health and success rate.
   - One retry on a transient network error.
   - Hedged request: if the first source has not answered in about 4 s, start the next one in parallel and take the first good result.
   - Add stable logging of which provider failed and why.
4. **HTTP client.**
   - One shared reqwest client with pooled keep-alive per host, sane connect/read timeouts and gzip/brotli.
   - No per-request client builds in providers. Find any `Client::builder()` in hot paths and route them to the shared client when headers allow.
5. **Investigate why search can return 0** while providers are up (e.g. Turkish normalization, query clamp, cache of an empty result). Fix it if it is a bug.

## You own (only edit these)
- `src-tauri/src/aggregator.rs`, `src-tauri/src/health.rs`, `src-tauri/src/net.rs`
- `src-tauri/src/providers/**`
- a new `src-tauri/src/breaker.rs`, plus the `mod` line in `src-tauri/src/lib.rs`

Do NOT touch `src-tauri/src/proxy.rs`, Android files or `web/src/**`: package 11 is editing proxy.rs at the same time. If cargo's build lock is busy, wait for it.

## Contracts to honor
- Tauri command names, argument and return types, and the hosted API JSON stay identical.
- Existing tests must pass.

## Acceptance criteria
- Unit tests for the breaker: open after N, cool-down, half-open, reset; nothing-found does not trip it.
- Unit tests for progressive collection, including a slow provider not delaying the result past the soft deadline. Use fake providers implementing the trait.
- `cd src-tauri && cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --lib --locked` all pass.
- The report explains the search-0 finding.

## Quality bar
Production code. No placeholders, TODOs or fake success paths. Comment the why. Never use Prettier. Use your own sub-agents for independent parts (breaker, aggregator, client audit).

## Report (end your final message with this)
Status. Files changed. What changed per point. Verification commands + results. Risks.
