# AGENTS.md
- Spike/experimental only. No production, secrets, deploy, or publish beyond this repo without Rizky approval. Velqu GA/deploy HOLD unchanged.
- Blood pre-alpha: pin toolchain version in README when changed; run `blood check` and default `bash smoke.sh` (health, echo, sum, and invalid cases) before commit.
- Contract is source of truth: edit contract.js/handlers.js, run `python3 tools/codegen.py`, commit generated/* + main.blood together. Never hand-edit generated files or the GENERATED HANDLER block. QPack not ported — do not claim parity.
- Test hooks only in separate `tools/codegen.py --test-hooks` smoke builds, and only with `VELQU_TEST_HOOKS=1` at startup. Default generated handler must contain none of the test hooks; restore default codegen before committing. Pass the separate executable via `bash smoke.sh --hook-bin PATH`.
- BloodJS sandbox: step/memory limits always set; handlers get no ambient fs/net/process.
