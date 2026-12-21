# PatchProof

PatchProof is a TypeScript proof-of-concept for the WeMakeDevs Night Shift Hackathon. It explores an evidence-first maintenance workflow: Scout selects safe maintenance work, Engineer prepares an isolated proposal, Verifier compares baseline and proposed behavior, and Reporter turns recorded evidence into a morning dashboard.

> **Important:** The checked-in recovery workflow and dashboard demonstrations are controlled development tests. They are not an unattended overnight run and do not claim that the official overnight requirement has already been completed.

## What the project does

### Scout

Scout can read either an explicitly labelled SonarQube fixture or live SonarQube Cloud findings. It filters out sensitive paths, security-sensitive findings, tests, and unsupported files before selecting one MiniCart maintenance candidate.

### Engineer

Engineer creates an isolated Git worktree and can invoke Tirion headlessly through the installed Omega/Tirion integration. The Engineer prompt restricts the approved file, forbids commits and pushes, and records a sanitized patch and evidence. The development command uses a clearly labelled test candidate; live mode requires explicit `--live` configuration.

### Verifier

Verifier creates baseline and proposed worktrees, runs the baseline and modified tests, and performs deterministic MiniCart behavior comparisons. The current normal verification configuration is 10,000 comparisons with a recorded seed. Recovery tests use a larger 100,000-comparison workload so interruption is observable.

Verifier checkpoints include the comparison index, patch identity, configuration, mismatches, evaluation counts, and generated-input trace batches. A resumed process validates those values before reuse. Completed comparison positions are skipped before either implementation is evaluated.

### Reporter

Reporter generates:

- `reports/development/latest.html`
- `reports/development/latest.json`
- `reports/development/latest.md`

The dashboard shows shift status, proposed code changes, test and behavior evidence, quality-gate status, human attention items, and genuine controlled recovery evidence when it exists. Development runs are labelled and are never presented as official overnight activity.

### Omega workflow and persistent checkpoints

The normal maintenance workflow uses Future AGI Omega with file-backed checkpoint storage and workflow resume support. The controlled recovery workflow uses the installed Omega `AgentWorkflowRunner`, `OmegaRuntime`, `ToolRegistry`, workflow steps, `runner.run`, and `runner.resume` APIs. Omega checkpoints and Verifier batch checkpoints are stored separately and written atomically.

### SonarQube Cloud

Live SonarQube Cloud mode requires explicit environment configuration. It never silently falls back to fixture data. Network, authentication, missing configuration, and malformed responses fail visibly.

## Requirements and installation

- Node.js 22.18 or newer
- npm
- Git
- A Git checkout

Install from a fresh clone:

```powershell
npm ci
npm run typecheck
npm test
```

No SonarQube token, Tirion provider key, or existing `storage/` directory is required for the controlled recovery test. The recovery test uses the sanitized fixture under `fixtures/recovery/`.

## Environment configuration

Copy the example file and fill it only for live SonarQube work:

```powershell
Copy-Item .env.example .env
```

The relevant values are:

```text
SONARQUBE_URL=https://sonarcloud.io
SONARQUBE_TOKEN=your-token
SONARQUBE_PROJECT_KEY=your-project-key
SONARQUBE_ORGANIZATION=your-organization
```

`.env` is ignored by Git. Never commit credentials.

## Development versus live mode

Development commands use clearly labelled synthetic or fixture inputs:

```powershell
npm run scout
npm run engineer:dev
npm run verify:dev -- --task engineer-77d7c7b08ae6
npm run report:dev
```

Live commands require explicit `--live` and valid SonarQube configuration:

```powershell
npm run scout -- --live
npm run shift -- --live
npm run report -- --live
```

The development recovery fixture is not a SonarQube finding and is not official overnight evidence. The fixture patch is a small readability-only MiniCart change that combines membership and coupon discounts into `totalDiscount`.

## Recovery test

The automated recovery test performs a real child-process interruption:

1. Copy the checked-in sanitized Engineer evidence and patch into a temporary recovery workspace.
2. Start an Omega-backed Verifier child process.
3. Wait for a real intermediate batch checkpoint.
4. Terminate only that child process.
5. Start a new process and resume the saved Omega checkpoint and Verifier batch checkpoint.
6. Run a separate uninterrupted reference process.
7. Compare final results and generated-input trace evidence.

Run it with:

```powershell
npm run recovery:test
```

Useful development-demo commands:

```powershell
npm run recovery:demo
npm run recovery:status
npm run recovery:resume
```

To reproduce a manual crash:

```powershell
npm run recovery:demo
npm run recovery:status
```

Wait until the status shows a positive `completedComparison` and a positive `remainingComparisons`. Then terminate only the PID recorded for the demonstration:

```powershell
$state = Get-Content ".\storage\recovery-demo\demo-process.json" | ConvertFrom-Json
Stop-Process -Id $state.pid -Force
```

Resume in a new process:

```powershell
npm run recovery:status
npm run recovery:resume
npm run recovery:status
```

The test evidence is written below `storage/recovery-tests/`, which is intentionally ignored and separate from official live evidence. The checked-in fixture remains the reproducible source; private historical Engineer evidence is not required.

## Recovery limitations

- Verifier isolation uses temporary Git worktrees. The parent repository must be a valid Git checkout with the referenced baseline available.
- A process can have legitimate in-memory work after its last atomic checkpoint. After a forced termination, that exact uncheckpointed amount cannot be observed retrospectively; the resumed process records its actual first evaluation and starts from the last persisted checkpoint.
- The controlled recovery test is Verifier-only. Tirion is outside its scope, so the evidence reports that Tirion invocation count is not applicable rather than claiming a measured zero.
- Live SonarQube recovery, unattended scheduling, GitHub pull requests, and merge automation are not implemented here.
- The project does not claim that the official overnight run has been completed.

## Current verification results

The current workspace has been verified with:

```text
npm run typecheck     Passed
npm test              7 test files passed, 44 tests passed, 0 failed
npm run recovery:test Passed; real child termination and fresh-process resume
npm run report:dev    Passed
```

A separate GUID-named temporary Git repository containing only public source, configuration, package files, README, license, and sanitized fixtures was also verified:

```text
npm ci                 Passed
npm run typecheck      Passed
npm test               7 test files passed, 44 tests passed, 0 failed
npm run recovery:test  Passed; 100,000 matching comparisons and 0 repeated evaluations
```

The clean `npm ci` reported package-audit findings from the dependency tree: 1 moderate and 2 critical advisories. No automatic audit fix was run.

The latest controlled recovery evidence measured:

```text
100,000 final comparisons
100,000 matching comparisons
0 mismatches
0 repeated completed comparisons
```

## GitHub readiness

The following are intended to be tracked:

- `src/patchproof/` source and tests
- `fixtures/` sanitized fixtures
- `vitest.config.ts`
- `package.json` and `package-lock.json`
- `.env.example`
- `README.md`
- `LICENSE`

The following remain ignored:

- `.env` and environment variants
- `node_modules/`
- `storage/`
- generated reports and logs
- temporary files
- isolated worktrees

Before committing, inspect the exact file list and run a bounded secret scan:

```powershell
git status --short
git diff --cached --name-only
Get-ChildItem -Recurse -File -Path src,fixtures | Select-String -Pattern 'SONARQUBE_TOKEN\s*=|Bearer\s+[A-Za-z0-9._-]+|api[_-]?key\s*[:=]|password\s*[:=]' -CaseSensitive:$false
```

The scan should report no credential values. Do not stage `storage/`, `.env`, generated logs, or worktrees.

## Assistance disclosure

ChatGPT/Codex was used for planning, review, and implementation assistance in this development session. Tirion is the primary coding tool integrated into the Engineer workflow. This disclosure does not imply that the official unattended overnight requirement has been completed.

## License

PatchProof is released under the MIT License. See [LICENSE](LICENSE).
