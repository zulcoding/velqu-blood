# AGENTS.md
- Spike/experimental only. No production, secrets, deploy, or publish beyond this repo without Rizky approval. Velqu GA/deploy HOLD unchanged.
- Blood pre-alpha: pin toolchain version in README when changed; `blood check` + smoke /health + /echo (valid + 400 invalid) before commit.
- Contract is source of truth: edit contract.js/handlers.js, run `python3 tools/codegen.py`, commit generated/* + main.blood together. Never hand-edit generated files or the GENERATED HANDLER block. QPack not ported — do not claim parity.
- Test hooks only via `codegen.py --test-hooks` smoke builds; default generated handler must contain no __leak__/__spin__ hooks. Restore default codegen before commit.
- BloodJS sandbox: step/memory limits always set; handlers get no ambient fs/net/process.
