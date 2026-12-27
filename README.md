# ad-astra (`grok-mcp`)

Production self-hosted **Model Context Protocol (MCP)** server (TypeScript/Node, Express,
`@modelcontextprotocol/sdk`) exposing 13 tools over Tailscale Funnel with stateless per-request
transports. Features concurrent multi-model orchestration (`ask_panel`) with classifier-based
routing, OpenRouter → direct API failover, timeout/salvage resiliency, embeddings-backed shared
memory, live prediction-market/RSS telemetry, and a pre-push live verification gate.

## Tools (13)

- **`ask_panel`** — ask one or more models concurrently and get raw, labeled
  answers back to synthesize yourself (or omit `specs` for classifier auto-routing).
  Per-spec backend (`grok` | `neon` | `sol` | `sonnet`; stale `argon`/`gemini`/`openai`/`opus` aliases remap safely), web grounding (`neon`),
  lens, `model_slug`. One spec failing doesn't fail the others.
- **`research_fanout`** — multi-leg evidence/web fanout (`google/gemini-helium` at medium effort).
- **`get_odds`** — live prediction-market odds. Defaults: Polymarket + Kalshi (real money). Optional sources: Manifold (play-money mana), Metaculus (community forecast, forecaster count), and PredictIt (real money; no published volume).
- **`get_news_digest`** — on-demand, *compressed* read of a curated RSS feed list
  (AI/frontier, macro/heterodox, light industry). Fetches the last N days, dedupes,
  has the LLM **compress** (not amplify) into a short digest, and emails it via Resend
  (`email:true` default returns only a short confirmation to save context; returns inline
  if `email:false` or if sending fails). **Never web-searches** — the curated `feeds.json` is the
  whole source list, by design. Quiet-when-quiet; on-demand only (no schedule). See
  [News digest](#news-digest-get_news_digest) below.
- **`get_metrics`** — latency, grounding-miss, failover/timeout, and error-class summary over logged `oracle`/`panel` and `research_fanout` seat calls.
- **`memory_search` / `memory_retrieve` / `memory_upsert` / `memory_list`** — shared `/root/memory` KB tools (`memory://index` resource).
- **`standing_todo_add`** — add-only signed park onto the open work board.
- **`standing_todo_update`** — append a timestamped note or update `next`, `priority`, or `blocked_on` on an open standing todo.
- **`personal_memory_sync`** — tier-1 personal memory sync helper.

- **`get_operator_context`** — read-only access to operator rules, agent guidance, and open standing todos.

Resources: `memory://index`, `lenses://frames`, `operator://rules`, `operator://agents`, `operator://claude`, and `todos://open`.

The retired `grok_x_search` tool is not exposed. For live web evidence, use grounded Neon in `ask_panel` or `research_fanout`.

## Configuration

All config is via environment variables in `/etc/grok-mcp.env` (template:
`astra-config/.env.example`). Secrets and the `MCP_PATH` mount are never committed.

| Var | Purpose |
| --- | --- |
| `OPENROUTER_API_KEY` | Primary inference gateway (Grok `x-ai/grok-4.7`, Sol, Opus, Muse Wonder, Neon/Helium via OR). |
| `GEMINI_API_KEY` | Gemini on the **direct** transport (`@google/genai` SDK) & OR→direct failover. |
| `GEMINI_TRANSPORT` | `openrouter` (prod env default) or `direct` (code fallback when unset) — see below. |
| `MCP_PATH` | Mount path(s). Treat as a credential. |
| `RESEND_API_KEY`, `NOTIFY_EMAIL_TO` | Alert email (scripts) **and** `get_news_digest` delivery. `NOTIFY_EMAIL_FROM` optional. |

## Gemini transport: OpenRouter (BYOK, default) vs direct


Panel synthesis uses the first second-opinion model for the caller family (Grok, OpenAI, and Google callers → Opus; Claude and unknown callers → Neon). Auto-fill seats Meta Muse Wonder second after the lead voice. Google callers skip automatic Neon grounding; explicitly forced grounding uses a non-Gemini web-grounded seat.

`ask_panel`'s **neon** specs can reach Google two ways, chosen by
`GEMINI_TRANSPORT`. **External behavior of `ask_panel` is identical either way** —
same signature, same per-spec controls, same output shape. Only the transport
for Gemini changes. Grok (`x-ai/grok-4.7`) always routes via OpenRouter.

- **`direct`** — first-party `@google/genai` SDK, AI Studio key auth.
  Thinking via `thinkingConfig`, grounding via the native `googleSearch` tool.
- **`openrouter`** (default) — OpenRouter's OpenAI-compatible `/chat/completions`, **BYOK**:
  add the same Google AI Studio key as a provider key in the OpenRouter dashboard
  (Settings → Integrations) so `google/*` calls route through it and bill your AI
  Studio credits (a small BYOK surcharge may apply). When credits eventually run
  out, switching to OpenRouter's own billing is a dashboard change, no code edit.
  - Model slugs: `google/gemini-4-neon` (panel seat & unknown-caller synthesize judge at low effort, no `service_tier`), `google/gemini-helium` (`research_fanout` grounded legs at medium effort), and `gemini-flash-lite-latest` direct primary → `google/gemini-3.5-flash-lite` OR fallback (classifier). *(Historical 2026-06 validation originally ran against `gemini-pro-latest`.)*
  - Reasoning: mapped to OpenRouter's unified `reasoning: { effort }`
    (`low|medium|high`, seat-configured).
  - **Grounding pins `engine:"native"`** — i.e. Gemini's own Google Search
    grounding passed through the gateway (same index/sources as direct), returned
    as `url_citation` annotations. It deliberately **never** uses OpenRouter's Exa
    web search and never sends domain filters (which silently force the Exa
    fallback). Exa is a different index and would change behavior.

### Why the direct path is retained

The direct path stays behind the flag for **instant rollback** (one env edit +
restart) — OpenRouter becomes a single point of failure for all Gemini traffic
once it's the default, and this guards against gateway outages, BYOK hiccups, or
OpenRouter changing its native-search routing. Full consolidation (delete the
direct path + drop the `@google/genai` dependency) is a deliberate later cleanup.

**Graduation criteria (to fully consolidate):** after a sustained period of
`GEMINI_TRANSPORT=openrouter` as default with zero forced fallbacks and no
grounding/cost regressions, remove the direct path and the SDK dependency in a
dedicated follow-up.

### Verification gates

Two unknowns were gated before flipping the default to `openrouter`:

- **Gate 1 — reasoning passthrough.** Same high-effort lensed prompt, direct vs
  OpenRouter; OpenRouter must show comparable reasoning depth (not a flattened
  quick answer).
- **Gate 2 — native grounding under BYOK.** A grounded prompt via OpenRouter must
  return real Google `url_citation` results (not absent, not Exa-flavored), at
  comparable cost.

**Status: both gates PASSED (2026-06-15) — default flipped to `openrouter`.**

- **Gate 1 ✅** Reasoning effort passes through and scales: OpenRouter `low`→286
  reasoning tokens, `high`→597, vs direct `high`→907 (same order of magnitude,
  not flattened). Effort is honored via `reasoning: { effort }`.
- **Gate 2 ✅** Native grounding survives the route under BYOK. Grounded calls
  return `vertexaisearch.cloud.google.com/grounding-api-redirect/...` citations
  (Google's own grounding, **not** Exa), and usage reports `"is_byok": true` with
  the inference cost billed upstream to the AI Studio key (OpenRouter `cost: 0`).
  So grounded Gemini also routes through OpenRouter; no direct-path fallback was
  needed.

The Gemini pins above are unprefixed OpenRouter slugs. The floating aliases `~openai/gpt-sol-latest` and `~anthropic/claude-opus-latest` retain the literal `~`.

## News digest (`get_news_digest`)

An on-demand primitive, not a cathedral: one tool, one pipeline, one config file.

```
you call tool -> fetch curated feeds (last N days) -> dedupe -> LLM COMPRESS -> email once + return inline
```

- **Config: `feeds.json`** (repo root) — sections (`ai`, `macro`, `industry`) and
  their sources. **Live-read on every call** like `lenses.md`: edit + commit, no
  rebuild/restart. Adding a source = drop a `{source, url}` into a section. The
  curated list **is** the quality control — the summarizer has no web access, so a
  source not in `feeds.json` cannot enter the digest.
- **Params:** `days` (default 4), `sections` (default all, render order
  **macro → AI → industry**), `email` (default true), `max_items` (default 24).
  `industry` is hard-capped at 3 (ambient awareness, not a dashboard). `ai` is
  capped at 6 (~half its old equal share of the global cap). Uncapped `macro`
  takes the remaining budget so the high-volume AI feeds can't starve it.
- **Delivery (`email`):** `email:true` (default) emails the full digest to the
  configured recipient (`NOTIFY_EMAIL_TO`) and returns **only a short confirmation**
  (per-section counts + window + recipient) — the token-saving path, keeping the
  digest out of the model context; on send failure it falls back to returning the
  digest inline. `email:false` returns the full digest inline, no mail. Exactly one
  email per call (no cross-call dedup).
- **Recency window = max(`days`-floor, time-since-last-run).** `days` is a FLOOR:
  every digest covers at least that many days, but auto-extends back to your last
  run if that was longer ago — so returning after two weeks catches up the whole
  gap, while running twice in an hour still shows ~4 days (never a near-empty
  digest). Implemented in the pure `resolveWindow()`; the last-run timestamp
  advances on every successful run. It's stored at
  `$STATE_DIRECTORY/news-digest-state.json` (`/var/lib/grok-mcp` on the box — the
  unit sets `StateDirectory=grok-mcp` because the hardened service can't write into
  the read-only repo), falling back to the gitignored `.news-digest-state.json` in
  the repo root for local/dev runs.
- **Importance bar (per-section):** the summarizer compresses, it doesn't gatekeep.
  **AI/frontier** keeps model releases, new features, upcoming/announced releases,
  pricing/access, significant research, AND the curated newsletters' roundups
  (surfacing the standout items inside) — culling only true trivia (version bumps,
  how-tos, self-promo). **Macro & industry** are *inclusive* — substantive
  analysis/essays are kept even when not "breaking" (a Construction Physics deep-dive
  is signal). Earlier the bar was too aggressive and culled good macro items; it's
  now scoped to AI-only tightness.
- **Feeds (`feeds.json`) — per-source `enabled: false`** keeps a source documented
  without paying its fetch timeout. AI labs **with** a real feed: OpenAI, Google AI,
  DeepMind, **Qwen**, Hugging Face. AI **curators/newsletters**: Simon Willison,
  TLDR AI, AINews (smol.ai), Zvi, Interconnects, Import AI, Exponential View, ChinAI,
  + keyword-filtered HN and MacRumors (Apple-AI). **No usable RSS → `enabled:false`
  placeholders** (surfaced via the curators/HN keyword filter instead): xAI/Grok,
  DeepSeek, Moonshot/Kimi, Z.ai/GLM, The Batch, Artificial Analysis. **No
  Google-News-style feeds** — that reintroduces the algorithmic intermediation the
  digest exists to remove. Macro: **Michael Pettis** is `enabled:false` (mpettis.com
  IP-blocked) with **Brad Setser / Follow the Money** as the active same-lens
  challenger; G&R uses its live `blog.gorozen.com` feed.
- **Compress, don't amplify.** The system prompt forces ruthless dedup, 1–2 lines
  per item, no hype, and *quiet-when-quiet* (a slow week says so, never pads).
- **Prior-challenging voices** (Wang, Pettis, Tooze) are flagged `challenger` in
  `feeds.json` and the prompt forbids dropping them — a digest that only confirms
  priors is the amplifying mirror in a nicer wrapper.
- **Summarization reuses the existing cores:** Gemini (`callGemini`, same transport
  as `ask_panel`) with a Grok fallback — **ungrounded** (`grounded:false`) always.
- **Email** goes through Resend (same API as `scripts/notify-email.sh`) but
  **fail-loud**: if the send fails the tool says so in the confirmation rather than
  pretending it was delivered. Subject: `Digest — {date} ({n} items)`.
- **Failed feeds are reported** in a digest footer (not silently swallowed) so a
  dead required-voice URL gets noticed and can be swapped live in `feeds.json`.
- **Upgrade path (deliberately absent in v1):** Hermes would own scheduling if you
  ever flip to a push; a Kimi/DeepSeek swarm enters only if the job grows from
  *summarizing a dozen items* into *wide gathering*. Until then: one call, on demand.

## Build / deploy

```sh
npm run build          # tsc -> build/
npm test               # pure unit tests (no billed calls)
sudo systemctl restart grok-mcp
```

Conventions: **manual commit** (commit by hand to avoid broken mid-edit states in
history); **no auto-push** (ad-astra backup is manual — push after confirmed
functional). `oddsTool` reads `kalshi-series.json` from `build/` — re-copy it
after a clean `tsc` if you wipe `build/`.
