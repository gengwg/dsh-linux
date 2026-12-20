# Subagent Hub 0.15.0 on DSH 0.3.0-rc.3

Measured 2026-12-17 against the installed runtime at `/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh`. This is a local compatibility result, not an upstream `rc.3` release certification.

## Result

**Subagent Hub 0.15.0 passed the available unit, runtime, Team, recovery, and native-slot checks on DSH 0.3.0-rc.3.** It is a reasonable candidate for an isolated user trial. Real-provider behavior and manual GUI acceptance remain untested.

- **323/323 unit tests passed.**
- **32/32 default runtime assertions passed.** These covered installation/loading, named role presets, route guards, official allowlist synchronization, named delegation, live configuration edits, concurrency, model badges, and configuration-mode behavior.
- **46/46 initial Team assertions passed.** These covered fresh/fork creation, model and reasoning-effort selection, role instructions, wake-ups, negative rejection cases, and ordinary native members remaining unbound.
- **17/17 recovery assertions passed** in a second OS process using the persisted Team state.
- **Native slot regression passed** for the model badge, header entry, and native sidebar body/type.
- The test command exited **0**. The Team runner reported intercepted streams and **no external model requests through the tested host model-stream paths**. This was not an OS-level network capture.

The saved reports have `done: true`, `legacyToolExecutor: false`, and `sessionAllowlist: false`, matching the modern DSH interfaces exercised by the tests.

## Provenance and isolation

- Downloaded `dsh-subagent-hub-0.15.0.tgz` from the upstream GitHub release and verified SHA-256 `e23dc4b38e7e4bc96b9a703e398af3ff3537e2063dce7a243f4a539e8d0b0922`.
- Compared `package.json`, `cordis.patch.yml`, `lib/`, `locale/`, `README.md`, `LICENSE`, and `icon.svg` against the `v0.15.0` tagged source: all shipped paths were byte-identical.
- The manifest has no install scripts. Official-settings writes default off; the upstream integration harness enables them only inside its throwaway profile.
- Installation and tests targeted temporary `HOME`/`DSH_HOME` locations and mock/intercepted model streams. The reviewed integration harness creates fresh throwaway profiles and does not write the active user profile.
- Test-only dependencies were installed with `npm ci --ignore-scripts`; npm reported **0 vulnerabilities** in that small root test dependency set. This is not a full transitively resolved production-plugin security audit.

## Test-harness change

Upstream `0.15.0` accepts only `0.2.2-rc.1`, `0.2.2-rc.2`, and `0.3.0-rc.2` in its integration runner. The first attempt therefore passed 323 unit tests and stopped with `No e2e suite for DSH 0.3.0-rc.3`.

For this measurement, the only intentional source-harness edits were version gates so `0.3.0-rc.3` follows the `0.3.0-rc.2` path:

- `test.sh`: run the default and routed-Team suites on rc.3.
- `test/e2e/run.sh`: admit rc.3 and use modern Team behavior.

No shipped plugin runtime file was changed; all remained byte-identical to the verified release archive. The installed `0.3.0-rc.2` upgrade-guide index lists no subagent, Agent Teams, tool-registry, or Subagent Hub surface migration relevant to this delta.

Reproduction command from the temporary tagged-source directory:

```sh
export DSH_SDK_DIR=/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh
export DSH_EXPECT_VERSION=0.3.0-rc.3
export DSH_TELEMETRY_DISABLED=1
export KEEP_HOME=1
bash test.sh
```

## Peer warning

`pnpm peers check` reports missing `@deepseek-ai/dsh`, `@deepseek-ai/cordis`, and `@deepseek-ai/cordis-plugin-loader` in the isolated profile ([saved output](/tmp/dsh-subagent-hub-smoke.yvqvCp/peers-check.txt)). These are supplied by the running DSH installation rather than installed as ordinary profile dependencies. The runner links the host dependencies into its isolated package/driver, and the complete integration suite and native-slot check passed. This warning did not prevent loading **in this setup**; it is not proof that every peer warning is benign or that the profile is a clean standalone dependency installation.

## Remaining limits

- No real model/provider request, account credential, production profile, or real repository was used.
- No manual browser/Desktop interaction was performed; the native-slot check is programmatic, not visual acceptance.
- No performance, cost, output-quality, or long-running production assessment was made.
- rc.3 support is local measured evidence from the rc.2 harness, not an upstream support declaration. A future plugin release should explicitly admit and test rc.3.

Artifacts are temporarily preserved under `/tmp/dsh-subagent-hub-smoke.yvqvCp`, `/tmp/hub-e2e-home.OLzHfm`, and `/tmp/hub-e2e-home.Rpila6`; `/tmp` is not durable storage.
