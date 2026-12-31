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
  `generated/treaty.js` (fetch-based Treaty client, validates requests before
  fetching and validates successful responses), `generated/openapi.json`
  (OpenAPI 3.1, including nonempty request/response strings) and `generated/handler.js`
  (validation+dispatch+`handlers.js` impls), injected into `main.blood`
  between GENERATED markers so the binary runs exactly the generated code.
  Response bodies are validated against the contract before leaving the
  sandbox (`{"fatal":...}` → 500 on mismatch).
- Handler sandboxed on a **pooled** BloodJS `SandboxHost`: handler evaluated
  once, persisted `__velquCall` closure per request, step budget 1,000,000
  (reset per host-started run) + a 16 MiB memory limit per host, no ambient
  fs/net/process for JS. The wrapper restores selected core bindings before
  each call; the host prunes added globals after completed dispatches.
  Execution failures (including throw and budget exhaustion) replace the
  host immediately; otherwise it is replaced before dispatch 1,001.
  `/health`, `/echo`, and `/sum` count; host-only 404/405 responses do not.
  This fixed-handler spike does not provide general per-request isolation or
  memory independence: other existing-global mutations and in-place changes
  to mutable builtins can persist until recycle.
- Pool ownership: the host lives in the raw `http.Handler` struct the
  pkg/http reactor drives serially. It cannot live in `http.App` layer
  state — `SandboxHost`/`Vm` is not `Portable`, so no `Mutex`/`Shared`, and
  layer captures are immutable. A channel-fed actor worker also works but
  measured slower (thread-wake latency eats the pooling win).

Files: `contract.js` (source of truth), `handlers.js` (impls only, no
validation), `tools/codegen.py`, `generated/*` (committed, header-marked),
`main.blood` (host + generated handler), `smoke.sh`,
`tools/check_parity.py` (independent OpenAPI schema and Blood host route
comparison against `contract.js`), `tools/treaty_smoke.mjs` (offline client
smoke with a fetch spy).

Before the Blood build, CI regenerates twice and requires the checked-in
artifacts to stay unchanged, checks OpenAPI and host route parity, and runs
the offline client smoke. That smoke verifies exact validation errors,
invalid requests never reaching fetch, request wiring, and successful
response validation. The separate post-build smoke exercises live HTTP.

## Running smoke

`bash smoke.sh` starts the default `./velqu` on port 18089 with the test
flag unset. It checks exact HTTP statuses and response bytes, including
normal echoes for `__leak__`, `__check__`, `__spin__`, and `__throw__`.
Default codegen omits these hooks entirely; setting the flag does not add
hooks to that binary.

For optional leak and quarantine coverage, build a separate executable
from `python3 tools/codegen.py --test-hooks` output, then restore default
codegen before committing or building `./velqu`. Run
`bash smoke.sh --hook-bin ./velqu-hooks` with that separate executable
(path relative to `smoke.sh`, or absolute). After stopping the default
server, smoke checks that the hook binary refuses startup without opt-in,
then starts it with `VELQU_TEST_HOOKS=1` and tests the hooks. The script
does not regenerate or build either binary.

## Architecture mapping Velqu Rust → Blood

| Velqu (Rust) | velqu-blood | Carries? |
|---|---|---|
| Rust HTTP host | Blood `pkg/http` raw `http.Handler` + own routing | yes, routes match; `http.App` layer state cannot hold a pooled SandboxHost (not Portable) |
| QuickJS-NG TS handlers | BloodJS JS handlers (`eval_sync`) | yes for plain JS; TS needs transpile step, BloodJS ES2015–2020 with gaps (Test262 ~70.5%) |
| Contract → validation | generated from contract.js (request+response) | yes |
| Contract → Treaty client | generated `generated/treaty.js` | yes, fetch-based |
| Contract → OpenAPI | generated `generated/openapi.json` 3.1 | yes |
| QPack binary codec | — | **gap**: design only (below) |
| TLS | Blood `pkg/tls` | unaudited pre-alpha, do not use in prod |
| Single binary | Blood native binary | yes, 3.21 MB arm64 pooled (host+JS engine) |

## Reported smoke and benchmarks (Oracle arm64 container, 2026-12-27)

Earlier pooled-spike results, before this merge: `blood check` and
`blood build velqu.main --release --opt 3` were reported successful, with a
pooled binary of **3,213,504 bytes** (fresh-sandbox spike: 3,344,576).
Reported contract and hook smoke results:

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

Reported benchmark (Oracle arm64 container, sequential, shared 2-core box loadavg
~1.1-2.9, same-box loadgen, errors=0; full receipt in the Velqu Blood
thread workspace): echo valid c1 p50 pooled **0.21/0.27 ms** vs
fresh-sandbox 0.38/0.31 ms vs Rust minimal rquickjs pooled fixture
0.24/0.22 ms. Pooling closes most of the c1 gap to pooled QuickJS but does
not beat it; c10/c50 are loadgen/scheduling-bound. RSS after load pooled
5.8 MB (recycle 1,000) vs fresh 4.5 MB vs Rust fixture 5.7 MB.

## Reported PR3 codegen evidence (Oracle arm64 container velqu-bench, 2026-12-27)

These results predate the merge; the `main.blood` hash is historical.

- Deterministic: codegen run twice locally and in the container gave
  identical sha256 for `generated/*` + `main.blood` (handler.js
  `e4c30fb8…`, openapi.json `fdb0e70f…`, treaty.js `ed5116c8…`,
  validation.js `c061f530…`, main.blood `5ab6d758…`).
- `tools/check_parity.py`: OpenAPI paths/methods/schema == contract for
  health/echo/sum. `blood check` ok, release build ok, binary 3,213,504 B.
- Default build live: health/echo/sum 200, sum-missing 400
  `b: required number`, test-hook names inert (normal echo, no `leaked`
  field; `__leak__` absent from the default generated handler).
- Earlier live Treaty smoke from the Oracle host: health/echo/sum results
  were reported identical to raw fetch;
  invalid echo and missing-field sum reject client-side with the contract
  error. Exit 0.
- `--test-hooks` build: the earlier smoke script reported 19/19 ok (contract routes incl.
  sum, leak→`leaked:false`, throw/spin quarantine, 404/405 incl. sum and
  POST /health). Default codegen restored and rebuilt after.

## Gaps / next slices

1. QPack codec: not generated. Design sketch: contract route/field order
   gives stable field ids; encode body as varint-tagged fields
   (id<<3|wiretype, string=length-prefixed, number=f64 or varint when
   integral, boolean=1 byte), generated JS encode/decode + Blood host
   content-type switch. Needs a parity oracle vs JSON before claiming.
2. Handler loading from files + hot reload (BloodJS `hot_reload_module`).
3. Multi-worker pooling (one host per reactor shard) once pkg/http
   sharding is wired; today one host serializes handler execution.
   Routing table in `main.blood` is still hand-mirrored from `contract.js`;
   CI checks it for exact method, path, and dispatch parity.
4. TLS only behind a terminator until Blood TLS is audited.
