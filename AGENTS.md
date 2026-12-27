# AGENTS.md
- Spike/experimental only. No production, secrets, deploy, or publish beyond this repo without Rizky approval. Velqu GA/deploy HOLD unchanged.
- Blood pre-alpha: pin toolchain version in README when changed; `blood check` + smoke /health + /echo (valid + 400 invalid) before commit.
- Contract is source of truth: validation in JS handler must match contract.js; Treaty/OpenAPI/QPack codegen not yet ported — do not claim parity.
- BloodJS sandbox: step/memory limits always set; handlers get no ambient fs/net/process.
