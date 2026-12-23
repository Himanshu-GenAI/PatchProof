# PatchProof

**Overnight maintenance for a TypeScript shopping cart** · WeMakeDevs Night Shift 2026

PatchProof watches SonarQube Cloud for maintenance work, checks MiniCart behavior on a schedule, and gives a developer a morning report. When Scout finds an eligible issue, Tirion can propose a focused change in a separate Git worktree. A human reviews the evidence before merging.

[Eight-hour log](runs/night-shift/activity.log) · [Morning report](runs/night-shift/morning-report.md) · [Structured events](runs/night-shift/events.jsonl) · [Recovery test results](runs/night-shift/recovery-summary.json)

## Project demo

[![Watch the PatchProof demo on YouTube](https://i.ytimg.com/vi/FodumyBgTbQ/maxresdefault.jpg)](https://www.youtube.com/watch?v=FodumyBgTbQ)

[Watch the demo on YouTube (2:55)](https://www.youtube.com/watch?v=FodumyBgTbQ)

See how Tirion proposes a change, how Omega resumes verification at comparison 501 after a worker stops, and what the morning report shows after eight hours of unattended monitoring.

## What happened on December 23

The completed live shift ran from **2:58:47 AM to 10:58:47 AM IST** on December 23, 2026. The [log](runs/night-shift/activity.log) records UTC, from `2026-12-22T21:28:47.903Z` to `2026-12-23T05:28:47.909Z`. Search for `SHIFT-START` and `SHIFT-END` to verify the interval.

| Measure | Observed |
| --- | --- |
| Shift | `shift-20261222212847903-7cec80` |
| Code revision | [b371128](https://github.com/Himanshu-GenAI/PatchProof/commit/b371128ad2bdcbc96f42c19f7584a82f1400bf0f) |
| SonarQube queries | 16, scheduled every 30 minutes |
| MiniCart regression checks | 32 batches of 1,000, scheduled every 15 minutes |
| Results | 32,000 passed, 0 failed |
| Recorded main branch quality gate | Passed |
| Operational failures / skipped operations / recoveries | 0 / 0 / 0 |

Scout found no eligible issues. Engineer proposed no patches, so the Verifier had no before-and-after comparisons to run. The 32,000 checks exercised the existing shopping cart independently. The shift spent about 27 seconds processing and most of the eight hours waiting for scheduled checks.

An earlier attempt was interrupted by a laptop restart. The completed shift started fresh. Its eight hours exclude that earlier attempt. The recovery demonstration below was a separate controlled test.

For the visual report, download [morning-report.html](runs/night-shift/morning-report.html) and open it in a browser. GitHub's file viewer shows the source. The [Markdown summary](runs/night-shift/morning-report.md) is readable directly on GitHub.

## How the team works

| Role | Responsibility |
| --- | --- |
| Scout | Queries SonarQube, filters sensitive and unsupported paths, and prioritizes eligible MiniCart issues. |
| Engineer | Uses headless Tirion in an isolated Git worktree to propose a small change for review. |
| Verifier | Runs the original and proposed tests, then compares both implementations on identical inputs. Matching examples cannot guarantee correctness. |
| Reporter | Builds a timeline, test results, quality status, and review actions from saved evidence. |

[Future AGI Omega](src/patchproof/workflow.ts) coordinates the agent steps. The [overnight scheduler](src/patchproof/overnight.ts) persists shift state and runs [regression checks](src/patchproof/regression.ts) independently of issue discovery. Omega workflow checkpoints and Verifier batch progress are stored separately. A passing main branch gate cannot approve an unreviewed patch. Check the proposed revision with SonarQube before merging. PatchProof does not automatically merge changes.

## Run locally

Use Git, npm and Node.js 22.18+ with TypeScript stripping enabled. The recorded run used Node.js 24.14.1 on Windows. Run these commands in PowerShell in a writable Git checkout.

```powershell
git clone https://github.com/Himanshu-GenAI/PatchProof.git
Set-Location PatchProof
npm ci
npm run typecheck
npm test
```

### Reproduce the pull-the-plug test

```powershell
npm run recovery:test
```

The [recovery test](src/patchproof/recovery.ts) uses a [saved MiniCart proposal](fixtures/recovery/) and needs no SonarQube credentials or Tirion provider key. It starts a dedicated worker, waits for a real intermediate checkpoint, forcibly terminates that worker, and starts another process. Omega resumes the workflow, and the Verifier skips completed batches. A separate uninterrupted run checks the results and input sequence.

In the [recorded test](runs/night-shift/recovery-summary.json), worker 22496 stopped after checkpoint 500. Worker 13428 started at comparison 501 and evaluated the remaining 99,500. All 100,000 results matched, with zero repeated completed comparisons. Work between checkpoints may be retried. This test covers Verifier recovery on a controlled input. It does not exercise live Tirion calls or remote SonarQube recovery.

### Run a live shift

1. Install and authenticate Sonar's Tirion CLI. Check provider access and spending limits before leaving it unattended.
2. Connect your own GitHub repository to SonarQube Cloud. Keep the required quality gate unchanged.
3. Create a local configuration from [.env.example](.env.example) if you do not already have one.

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Set `SONARQUBE_URL`, `SONARQUBE_TOKEN`, `SONARQUBE_PROJECT_KEY`, and `SONARQUBE_ORGANIZATION` locally. Never commit the token. Run the preflight and review all warnings, including the provider budget.

```powershell
npm run overnight:check
```

Choose **one** command for the desired run. A rehearsal uses shorter intervals.

```powershell
# 15-minute rehearsal
npm run overnight -- --live --minutes 15

# Eight-hour shift
npm run overnight -- --live --hours 8
```

Keep the computer awake and connected. From a separate terminal, inspect progress and open the latest report once generated.

```powershell
npm run overnight:status
Start-Process .\reports\live\latest.html
```

If the process stops unexpectedly, first confirm the original worker is gone. Run `npm run overnight:resume` to continue the saved shift. Its original finish time remains in effect. Starting another shift creates a new ID.

### Explore the development example

`npm run scout` uses fixture data. With Tirion configured, run `npm run engineer:dev`, then `npm run verify:dev -- --task <task-id>` using the returned task ID, followed by `npm run report:dev`. Open `reports/development/latest.html`. This demonstration is separate from live evidence.

## Evidence and privacy

The public `runs/night-shift/` folder contains selected live logs and reports plus a separate recovery summary. The recovery summary includes selected fields from the recorded test and omits local paths and the full input trace. Raw state, private logs, credentials and temporary worktrees stay local. Review exports before publishing.

## Tools and disclosure

Tirion was the primary coding tool and powers the Engineer workflow. Future AGI Omega coordinates execution. SonarQube Cloud provides findings and the quality gate. ChatGPT/Codex assisted with planning, implementation guidance, troubleshooting, verification, documentation and demo production. The recovery clip uses a monitor of real test processes with waiting periods cut. The earlier live monitoring clip shows the interrupted attempt. FFmpeg was used for video preparation.

## License

[MIT](LICENSE)
