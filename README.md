# velqu-blood (spike)

Can Velqu run on Blood? Velqu today: Rust HTTP host + TypeScript handlers on
QuickJS-NG, one contract driving validation, Treaty client, OpenAPI, QPack.
This spike ports the smallest slice: **Blood host (`pkg/http`) + BloodJS
handler** with contract validation. Spike only — Velqu GA/deploy HOLD unchanged,
no production use (Blood pre-alpha, TLS/crypto unaudited).

Toolchain pinned: Blood **0.0.24** (`#65b46083`), BloodJS **v0.5.1**
(`bona-sh/bloodjs`, commit `ea1c5589`).

## What runs

- `GET /health` → `{"status":"ok","service":"velqu-blood"}`
- `POST /echo` — generated validation (`name: string`, `count: number`,
  both required), returns `{name, count, doubled}`; invalid → `400 {"error":...}`
- `POST /sum` — second contract route (`{a,b}` → `{sum}`), proving codegen
  is not echo-hardcoded: validation, Treaty method and OpenAPI path all
  generated from its contract entry with no manual generated edits.
- **Contract codegen**: `contract.js` is the one source; `tools/codegen.py`
  (Python stdlib, contract is JSON so no JS eval) deterministically
  generates `generated/validation.js` (request+response validators),
  `generated/treaty.js` (fetch Treaty client, validates client-side),
  `generated/openapi.json` (OpenAPI 3.1) and `generated/handler.js`
  (validation+dispatch+`handlers.js` impls), injected into `main.blood`
  between GENERATED markers so the binary runs exactly the generated code.
  Response bodies are validated against the contract before leaving the
  sandbox (`{"fatal":...}` → 500 on mismatch).
- Handler sandboxed on a **pooled** BloodJS `SandboxHost`: handler evaluated
  once, persisted `__velquCall` closure per request, step budget 1,000,000
  (reset per host-started run) + memory limit 16 MiB per request, no ambient
  fs/net/process for JS. Added globals are pruned host-side after each
  request and core builtins restored, so one request cannot pollute the
  next; handler error / budget exhaustion quarantines (recreates) the host,
  and the host recycles every 1,000 requests.
- Pool ownership: each host lives in the raw `http.Handler` struct its
  pkg/http reactor drives serially. It cannot live in `http.App` layer
  state — `SandboxHost`/`Vm` is not `Portable`, so no `Mutex`/`Shared`, and
  layer captures are immutable. A channel-fed actor worker also works but
  measured slower (thread-wake latency eats the pooling win).
- **Multi-shard pooling**: `http.listen_shards` (SO_REUSEPORT listener per
  shard) + `http.serve_sharded_until`, whose `make_handler` factory creates
  one handler + pooled `SandboxHost` per shard thread; the kernel
  load-balances new connections, no channel wake in the request path, no
  host shared between threads. Shard count via `VELQU_SHARDS` (decimal,
  clamped 1..8, default 2; `VELQU_SHARDS=1` = original single-host).
  Reset/quarantine/recycle are per shard.
- **Hot reload (opt-in, default off)**: set `VELQU_HANDLER_FILE` to a
  local handler.js path and a watcher task polls it every 50 ms
  (mtime+len+inode stamp). A changed file is built into a candidate pool
  and probed (health/echo/sum must answer 200) before it is published to
  a `Shared<Mutex<SourceState>>` with a bumped version; each shard swaps
  its pool between requests on its serial reactor, so in-flight requests
  finish on the version they started with. Broken syntax, load-time
  throw, failed probe, unreadable or >1 MiB file: rejected, previous
  version keeps serving, rejection logged; the same stamp is not retried
  until the file changes again. If a shard's own swap rebuild/probe
  fails transiently, it keeps serving the old pool and retries with
  quadratic backoff (capped at 64 skipped requests); its version marker
  advances only on a successful swap, so it converges once the cause
  clears without another file edit. Unset env = embedded handler, exactly the
  pre-reload behaviour. Security: the path comes only from the operator's
  environment — never from a request body or remote source, and there is
  no reload endpoint. BloodJS `hot_reload_module` exists only on
  GameHost (module exports), not SandboxHost, so reload is host
  replacement, which also guarantees no global state leaks across
  versions. Watcher+shared-state exists because the `http.Handler` trait
  is strictly pure (impl methods cannot declare `needs`) and
  `std.sys.Env` is not Shareable into a shard factory. Shards now run as
  forked reactors on `http.listen_reuseport_on` + `http.serve_handler`
  with handlers constructed in-process, because service evidence behind
  `serve_sharded_until`'s `from {}` factory is rebuilt per shard thread
  and cannot carry the shared source state.

Files: `contract.js` (source of truth), `handlers.js` (impls only, no
validation), `tools/codegen.py`, `generated/*` (committed, header-marked),
`main.blood` (host + generated handler), `smoke.sh`,
`tools/check_parity.py` (OpenAPI == contract assert),
`tools/treaty_smoke.mjs` (Treaty vs raw fetch assert).
Test hooks (`__leak__`/`__check__`/`__spin__`/`__throw__`) are NOT in the
default generated handler; they exist only in a `--test-hooks` codegen
build for smoke, then default codegen is restored.

## Architecture mapping Velqu Rust → Blood

| Velqu (Rust) | velqu-blood | Carries? |
|---|---|---|
| Rust HTTP host | Blood `pkg/http` raw `http.Handler` + generated routing table | yes; routing generated from contract.js into main.blood, no hand-mirror; `http.App` layer state cannot hold a pooled SandboxHost (not Portable) |
| QuickJS-NG TS handlers | BloodJS JS handlers (`eval_sync`) | yes for plain JS; TS needs transpile step, BloodJS ES2015–2020 with gaps (Test262 ~70.5%) |
| Contract → validation | generated from contract.js (request+response) | yes |
| Contract → Treaty client | generated `generated/treaty.js` | yes, fetch-based |
| Contract → OpenAPI | generated `generated/openapi.json` 3.1 | yes |
| QPack binary codec | generated `generated/qpack.js` + host content-type switch | yes, parity-oracle proven vs JSON (below); spike format, not Velqu QPack wire-compatible |
| TLS | Blood `pkg/tls` | unaudited pre-alpha, do not use in prod |
| Single binary | Blood native binary | yes, 3.34 MB arm64 multi-shard (host+JS engine) |

## Smoke evidence (Oracle arm64 container, 2026-12-27)

`blood check` ok; `blood build velqu.main --release --opt 3` ok,
binary **3,213,504 bytes** pooled (fresh-sandbox spike was 3,344,576).
`bash smoke.sh` all ok, including leak/reset and quarantine cases:

```
GET  /health                          -> 200 {"status":"ok","service":"velqu-blood"}
POST /echo {"name":"rizky","count":21} -> 200 {"name":"rizky","count":21,"doubled":42}
POST /echo {"name":"rizky","count":"x"} -> 400 {"error":"count: required number"}
POST /echo {}                          -> 400 {"error":"name: required string"}
POST /echo nope                        -> 400 {"error":"invalid json"}
POST /echo {"name":"__leak__",...}     -> 200 (pollutes globals, poisons JSON)
POST /echo {"name":"__check__",...}    -> 200 {"leaked":false,...}
POST /echo {"name":"__throw__",...}    -> 500, next echo 200 (quarantine)
POST /echo {"name":"__spin__",...}     -> 500 step budget, next echo 200
```

Bench (Oracle arm64 container, sequential, shared 2-core box loadavg
~1.1-2.9, same-box loadgen, errors=0; full receipt in the Velqu Blood
thread workspace): echo valid c1 p50 pooled **0.21/0.27 ms** vs
fresh-sandbox 0.38/0.31 ms vs Rust minimal rquickjs pooled fixture
0.24/0.22 ms. Pooling closes most of the c1 gap to pooled QuickJS but does
not beat it; c10/c50 are loadgen/scheduling-bound. RSS after load pooled
5.8 MB (recycle 1,000) vs fresh 4.5 MB vs Rust fixture 5.7 MB.

## Codegen evidence (Oracle arm64 container velqu-bench, 2026-12-27)

- Deterministic: codegen run twice locally and in the container gives
  identical sha256 for `generated/*` + `main.blood` (handler.js
  `e4c30fb8…`, openapi.json `fdb0e70f…`, treaty.js `ed5116c8…`,
  validation.js `c061f530…`, main.blood `5ab6d758…`).
- `tools/check_parity.py`: OpenAPI paths/methods/schema == contract for
  health/echo/sum. `blood check` ok, release build ok, binary 3,213,504 B.
- Default build live: health/echo/sum 200, sum-missing 400
  `b: required number`, test-hook names inert (normal echo, no `leaked`
  field; `__leak__` absent from generated handler + main.blood).
- Treaty (`node tools/treaty_smoke.mjs` from Oracle host against the
  container server): health/echo/sum results identical to raw fetch;
  invalid echo and missing-field sum reject client-side with the contract
  error. Exit 0.
- `--test-hooks` build: full `smoke.sh` 19/19 ok (contract routes incl.
  sum, leak→`leaked:false`, throw/spin quarantine, 404/405 incl. sum and
  POST /health). Default codegen restored and rebuilt after.

## Routing + QPack evidence (Oracle arm64 container velqu-bench, 2026-12-27)

- Routing table is GENERATED: codegen injects `route_name`/`known_path`
  Blood functions into main.blood (GENERATED ROUTING markers) from
  contract.js. Proof: adding a temporary `GET /ping` route to contract.js
  (+ impl) and rerunning codegen put `/ping` into the routing table,
  Treaty and OpenAPI with no manual main.blood edit; reverting restored
  byte-identical digests. 404 unknown path / 405 known path wrong method
  verified in smoke + QPack parity.
- QPack spike format: varint-tagged fields, tag = (field_id<<3)|wire,
  field_id = contract field order per body/response schema; wire 0 =
  varint (boolean 0/1, integer number zigzag), wire 2 = length-prefixed
  bytes (string UTF-8; non-integer number as ASCII decimal — exact JS
  round-trip, spike simplification instead of f64 bits). Unknown field
  ids skipped (mirrors JSON additionalProperties), duplicates last-wins,
  wrong wire type / missing field give the same validation error as JSON,
  malformed bytes give `400 invalid qpack`. Errors encode as
  `{error, kind}` fields. Content-type `application/x-qpack` switches
  request+response; Treaty `createClient(base, fetch, {qpack: true})`.
  Host<->JS crossing is string-only in BloodJS, so wire bytes cross that
  boundary as hex internally; the HTTP wire stays binary. This is NOT
  wire-compatible with Velqu Rust QPack.
- Parity oracle `tools/check_qpack_parity.mjs` vs live server: corpus
  echo/sum/health valid, unicode+astral, fractional, missing, wrong-type,
  unknown-field, duplicate-field, malformed, unknown wire type, trailing
  truncated varint, 404/405 — JSON and QPack agree on status + decoded
  payload/error. Treaty QPack == Treaty JSON. Round-trip all routes.
  Deterministic decoder fuzz 2,000 mutated/random inputs: 152 decoded,
  1,848 clean `invalid qpack`/`validation:` errors, 0 unclean; live fuzz
  50 random bodies -> only 200/400, health ok after.
- Sizes (honest): echo req JSON 27B vs QPack 9B, resp 40B vs 11B; sum
  req 15B vs 4B, resp 10B vs 2B; health resp 39B vs 17B; fractional sum
  req 19B vs 12B (decimal strings); error resp barely smaller (33B vs
  30B, kind field overhead).
- Deterministic codegen digests identical local + container; blood check
  ok, release build ok, binary 3,213,504 B; `--test-hooks` smoke 19/19,
  default restored (no `__leak__` in generated handler/main.blood).
  Two bugs found+fixed on the way: regex backslash cannot live in the
  Blood string literal the handler is injected into (decimal validation
  is a manual scan now), and BloodJS `String.fromCharCode(surrogate)`
  mangles astral characters (decoder uses `String.fromCodePoint`).

## Gaps / next slices

1. QPack hardening: f64 wire type instead of decimal strings, nested
   objects/arrays in contract, Velqu Rust QPack wire compatibility.
2. TLS only behind a terminator until Blood TLS is audited.
3. Hot reload covers the whole generated handler.js; contract changes
   still need codegen (routing table is compiled into main.blood), and
   there is no authenticated admin trigger — file polling only.

## Multi-shard evidence (Oracle arm64 container velqu-bench, 2026-12-27)

Design from pkg/http 0.0.24 signatures: `listen_shards` +
`serve_sharded_until(listeners, stop, idle_poll_ms, make_handler,
close_handler)` — factory-per-shard, so each shard thread owns its handler
and pooled SandboxHost; nothing non-Portable crosses threads.
`VELQU_SHARDS` env, clamped 1..8, default 2. Threads observed: shards
1/2/4 -> 1/3/5 OS threads; under spin load CPU utime splits across shard
threads (ms2: 105+84 ticks on two threads; ms4: 54/51/42/55 on four).

Smoke at shards=2: `--test-hooks` smoke.sh 19/19; cross-shard isolation —
after `__leak__`, 20 fresh-connection `__check__` all `leaked:false`; after
`__throw__`+`__spin__` quarantine, 20 fresh-connection echo all 200.
Treaty + QPack parity + OpenAPI parity green at shards=2, default restored
(no hooks in generated handler/main.blood). Binary 3,344,576 B.

Bench (sequential, 2 passes, shared 2-core box, same-box Python loadgen,
errors=0, byte-identical bodies; loadavg at pass starts 0.46-3.21):
echo valid c1 p50 ~0.21 ms and c10 ~3.8k rps / c50 ~3.5-4.1k rps for
old-single, shards 1, 2 and 4 alike — no throughput win, because the
ceiling is the loadgen/box (health c10/c50 caps at the same ~4.5k rps;
handler cost ~7us is noise next to HTTP+loadgen). Shard parallelism is
real where the handler is CPU-bound: 8 concurrent `__spin__` (step-budget)
requests wall 86/86/87 ms at shards=1, 82/75/72 ms at shards=2,
67/67/67 ms at shards=4 (2 cores shared with 8 curl clients, reuseport
hash imbalance; not 2x/4x). Costs: RSS idle 4.6 MB single -> 5.4 MB
shards=2 -> 6.1-6.8 MB shards=4; RSS after load 7.0 -> 8.9-9.3 -> 14.4-14.9
MB; cold start ~3.0 ms single -> ~3.5-4.2 ms shards=2. Verdict: keep
default 2 for CPU-bound handler headroom and isolation; do not claim an
echo throughput win on this box/loadgen.

## Hot-reload evidence (Oracle arm64 container velqu-bench, 2026-12-27)

`smoke_reload.sh` at `VELQU_SHARDS=2` with `VELQU_HANDLER_FILE` pointing
at a copy of `generated/handler.js`: v1 served doubled=20; file replaced
with tripled + `service: "velqu-blood-v2"` marker -> 20/20 fresh
connections doubled=30 (both shards converged), health marker v2;
broken-syntax file, load-time-throw file and probe-failing file (health
status "bad") each rejected with v2 still serving 20/20; rollback to v1
file -> 20/20 doubled=20. Server log: `reload ok version=1..3
dur_us=4449/1390/1309` (validate+probe+publish ~1.3 ms warm), three
`reload rejected (eval/probe), previous version serving`. Regression on
the same build: `--test-hooks` smoke.sh 19/19 at shards=2, default
restored (no `__leak__`), Treaty + QPack parity (corpus + decoder fuzz
2000 bad=0 + live fuzz 50) + OpenAPI parity green, binary 3,279,040 B.
Per-request overhead of reload mode (version check = one mutex read;
c1 keep-alive echo n=2000, 2 passes each, shared box): reload off p50
0.216/0.213 ms, reload on p50 0.221/0.216 ms — no measurable difference
within box noise. Note: a stale velqu process left listening on the
SO_REUSEPORT group during development initially masked convergence
(half the connections landed on the old process); with it killed,
20/20 convergence is consistent across repeated runs.
