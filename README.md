# PatchProof

> Your AI engineering team works overnight. Every fix comes with evidence.

PatchProof is an autonomous code-maintenance prototype for the WeMakeDevs Night Shift Hackathon. It retrieves SonarQube findings, safely prioritizes a MiniCart maintenance candidate with Scout, and runs that decision through a durable Future AGI Omega workflow.

## Current capabilities

- TypeScript and Node.js 22.18+ project setup.
- MiniCart shopping calculations with deterministic business rules.
- SonarQube issue retrieval through a small native `fetch` client.
- Offline development using a clearly labelled synthetic fixture.
- Explicit live SonarQube mode using environment configuration.
- Scout filtering for safe `src/minicart/*.ts` implementation files.
- Sensitive-file and high-risk issue exclusions.
- Future AGI Omega workflow execution with file-backed checkpoints.
- File-backed Omega tool journaling for safe resume behavior.
- CLI commands for Scout, shifts, resume, and status.

Engineer, Verifier, Reporter, Tirion headless changes, and GitHub pull-request creation are intentionally not implemented yet.

## Requirements

- Node.js 22.18 or newer
- npm
- A Git checkout

## Setup

```powershell
npm install
npm run typecheck
npm test
```

The repository uses only the published `@future-agi/omega-core` package for Omega orchestration. It does not require unrelated `@omega/*` packages.

## Offline demonstration

The default commands use `fixtures/sonarqube-open-issues.json`. That file has `_fixture: true` and is explicitly synthetic; it is not a real SonarQube report.

```powershell
npm run scout
npm run shift
npm run status
```

To demonstrate recovery, pause after issue retrieval and resume in a second command:

```powershell
npm run shift -- --pause-after-retrieve
npm run status
npm run resume
```

The workflow writes private runtime files under `storage/`, which is ignored by Git.

## Live SonarQube Cloud mode

Create a local `.env` file from `.env.example`, then fill it with values from your SonarQube Cloud project. `.env` is ignored and must never be committed.

```text
SONARQUBE_URL=https://sonarcloud.io
SONARQUBE_TOKEN=your-token
SONARQUBE_PROJECT_KEY=your-project-key
SONARQUBE_ORGANIZATION=your-organization
```

Run live mode explicitly:

```powershell
npm run scout -- --live
npm run shift -- --live
```

Live mode never falls back to the fixture. Missing configuration, authentication errors, network failures, and malformed responses fail visibly. If SonarQube returns no issues, PatchProof reports zero findings.

## Git safety

Before committing, inspect the staged file list and confirm that `.env`, `storage/`, logs, temporary files, and working copies are absent:

```powershell
git status --short
git diff --cached --name-only
```

Do not commit tokens, private checkpoints, generated logs, or local working copies.

## License

PatchProof is released under the MIT License. See [LICENSE](LICENSE).
