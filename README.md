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
- `POST /echo` — JS handler validates contract (`name: string`, `count: number`,
  both required), returns `{name, count, doubled}`; invalid → `400 {"error":...}`
- Handler sandboxed on a **pooled** BloodJS `SandboxHost`: handler evaluated
  once, persisted `__velquCall` closure per request, step budget 1,000,000
  (reset per host-started run) + a 16 MiB memory limit per host, no ambient
  fs/net/process for JS. The wrapper restores selected core bindings before
  each call, and the host prunes added globals after successful calls. Handler
  errors and budget exhaustion quarantine (replace) the host immediately;
  otherwise it is replaced before serving its 1,001st echo request. This is
  a fixed-handler spike, not general per-request isolation or memory
  independence: other existing-global mutations and in-place changes to
  mutable builtins can persist until the host is replaced.
- Pool ownership: the host lives in the raw `http.Handler` struct the
  pkg/http reactor drives serially. It cannot live in `http.App` layer
  state — `SandboxHost`/`Vm` is not `Portable`, so no `Mutex`/`Shared`, and
  layer captures are immutable. A channel-fed actor worker also works but
  measured slower (thread-wake latency eats the pooling win).

Files: `main.blood` (host + handler, single source — the old `handler.js`
copy was removed to kill drift), `contract.js` (contract source of truth,
spike form), `smoke.sh` (contract + leak/quarantine smoke).

The `__leak__`, `__check__`, `__spin__`, and `__throw__` names echo normally
by default. Only `VELQU_TEST_HOOKS=1` at server startup enables their test
behavior. `bash smoke.sh` starts `./velqu` on port 18089 without the flag,
checks exact statuses and response bytes, then stops it and restarts it in
hook mode to exercise pruning, binding restoration, and quarantine.

## Architecture mapping Velqu Rust → Blood

| Velqu (Rust) | velqu-blood | Carries? |
|---|---|---|
| Rust HTTP host | Blood `pkg/http` raw `http.Handler` + own routing | yes, routes match; `http.App` layer state cannot hold a pooled SandboxHost (not Portable) |
| QuickJS-NG TS handlers | BloodJS JS handlers (`eval_sync`) | yes for plain JS; TS needs transpile step, BloodJS ES2015–2020 with gaps (Test262 ~70.5%) |
| Contract → validation | contract.js + hand-written JS validation | partial: validation yes, codegen no |
| Contract → Treaty client | — | **gap**: no codegen yet |
| Contract → OpenAPI | — | **gap** |
| QPack binary codec | — | **gap** |
| TLS | Blood `pkg/tls` | unaudited pre-alpha, do not use in prod |
| Single binary | Blood native binary | yes, 3.21 MB arm64 pooled (host+JS engine) |

## Reported smoke and benchmarks (Oracle arm64 container, 2026-12-27)

Before the test-hook gate and two-phase smoke changes, `blood check` and
`blood build velqu.main --release --opt 3` were reported OK, with a pooled
binary of **3,213,504 bytes** (fresh-sandbox spike: 3,344,576). The earlier
smoke run reported these contract and hook results:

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

## Gaps / next slices

1. Contract codegen: generate validation + Treaty + OpenAPI from contract.js
   (build-time script), instead of hand-written validation.
2. Handler loading from files + hot reload (BloodJS `hot_reload_module`);
   remove the `__leak__`/`__check__`/`__spin__`/`__throw__` test hooks.
3. QPack codec in Blood or JS.
4. Multi-worker pooling (one host per reactor shard) once pkg/http
   sharding is wired; today one host serializes handler execution.
5. TLS only behind a terminator until Blood TLS is audited.
