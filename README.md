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
- Handler sandboxed per request: BloodJS `SandboxHost`, step budget 1,000,000,
  memory limit 16 MiB, no ambient fs/net/process for JS.

Files: `main.blood` (host + embedded handler), `handler.js` (same handler,
readable copy), `contract.js` (contract source of truth, spike form).

## Architecture mapping Velqu Rust → Blood

| Velqu (Rust) | velqu-blood | Carries? |
|---|---|---|
| Rust HTTP host | Blood `pkg/http` `http.App` | yes, routes match |
| QuickJS-NG TS handlers | BloodJS JS handlers (`eval_sync`) | yes for plain JS; TS needs transpile step, BloodJS ES2015–2020 with gaps (Test262 ~70.5%) |
| Contract → validation | contract.js + hand-written JS validation | partial: validation yes, codegen no |
| Contract → Treaty client | — | **gap**: no codegen yet |
| Contract → OpenAPI | — | **gap** |
| QPack binary codec | — | **gap** |
| TLS | Blood `pkg/tls` | unaudited pre-alpha, do not use in prod |
| Single binary | Blood native binary | yes, 3.34 MB arm64 (host+JS engine) |

## Smoke evidence (Oracle arm64 container, 2026-12-27)

`blood check` ok; `blood build velqu.main --release --opt 3` ok,
binary **3,344,576 bytes**.

```
GET  /health                          -> 200 {"status":"ok","service":"velqu-blood"}
POST /echo {"name":"rizky","count":21} -> 200 {"name":"rizky","count":21,"doubled":42}
POST /echo {"name":"rizky","count":"x"} -> 400 {"error":"count: required number"}
POST /echo {}                          -> 400 {"error":"name: required string"}
POST /echo nope                        -> 400 {"error":"invalid json"}
```

## Bench vs Rust QuickJS-NG fixture (Oracle arm64, 2026-12-27)

Same fixture both sides (GET /health, POST /echo valid/invalid, identical
handler JS, byte-identical responses, errors=0), sequential, two passes,
same-box Python keep-alive loadgen on a shared 2-core box (loadavg 1.3-2.5;
c10/c50 loadgen/scheduling-bound, relative only). Rust side is
`bench/rust-host`: minimal Rust + rquickjs 0.15 host, pooled thread-local
QuickJS context + compiled handler, 16MiB limit — **not** the full Velqu
framework. Fixture + runner in `bench/` (`run_bench.py`, `loadgen.py`,
`sandbox-micro/`).

| cell | Blood+BloodJS (fresh sandbox/req) | Rust+QuickJS-NG (pooled) |
|---|---|---|
| binary | 3.34 MB | 1.51 MB |
| RSS idle / after load | 4.34 / 4.52 MB | 3.22 / 5.69 MB |
| cold start median | ~3.0 ms | ~3.1 ms |
| GET /health c1 rps, p50 | 7529/8261, 0.128/0.107ms | 6026/5599, 0.146/0.171ms |
| POST /echo valid c1 rps, p50 | 2597/3035, 0.314/0.313ms | 4574/4026, 0.205/0.208ms |
| POST /echo valid c10 rps, p50 | 5201/6049, 1.50/1.43ms | 3453/3672, 2.58/2.50ms |
| POST /echo valid c50 rps, p50 | 4033/4412, 9.63/9.68ms | 3498/3475, 11.28/11.07ms |
| POST /echo invalid c1 rps | 2143/3158 | 4305/4281 |

Sandbox micro (n=20000, handler call only, ns/op): BloodJS fresh host +
eval ~88k, reused host re-eval ~34.5k, reused + persisted fn ~7.2k;
QuickJS-NG fresh context + eval ~200k, pooled re-eval ~29k, pooled
compiled fn ~4.0k.

Verdict: per-request fresh SandboxHost is ~12x the persisted-fn handler
cost and loses c1 echo latency to pooled QuickJS (p50 0.31 vs 0.21ms);
pooled/reused SandboxHost with persisted handler is required (globals
persist across calls — manage state leak/quarantine like Velqu). Blood
host throughput at c10/c50 still matched/beat the thread-per-connection
rust fixture here. A/A repeat: rust stable, blood pass2 degraded -43%
(shared-box noise) — c10/c50 lead is directional, c1 gap is consistent.

## Gaps / next slices

1. Contract codegen: generate validation + Treaty + OpenAPI from contract.js
   (build-time script), instead of hand-written validation.
2. Handler loading from files + hot reload (BloodJS `hot_reload_module`),
   pooled/reused SandboxHost vs per-request.
3. QPack codec in Blood or JS.
4. Pooled SandboxHost + persisted handler fn in the host (bench verdict
   above), then re-bench c1 on a quiet box.
5. TLS only behind a terminator until Blood TLS is audited.
