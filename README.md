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

Bench skipped: Oracle busy with other bench workers (load >2); c1 bench owed
before any speed claim. Per-request sandbox creation cost is the open question
vs Velqu's pooled QuickJS contexts.

## Gaps / next slices

1. Contract codegen: generate validation + Treaty + OpenAPI from contract.js
   (build-time script), instead of hand-written validation.
2. Handler loading from files + hot reload (BloodJS `hot_reload_module`),
   pooled/reused SandboxHost vs per-request.
3. QPack codec in Blood or JS.
4. Bench c1/c10/c50 vs Velqu Rust on same fixture, quiet box.
5. TLS only behind a terminator until Blood TLS is audited.
