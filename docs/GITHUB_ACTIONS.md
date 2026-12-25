# GitHub Actions

Toolchain has three GitHub Actions workflows for tests, builds, and npm releases, and a separate workflow for pull request rules.
Each workflow can use all applications or one application from `apps/`.
Each workflow has a dry-run mode.
The separate [Secrets workflow](../.github/workflows/secrets.yml) scans all local history and working files without an application selection.
Release also calls it and publishes only after a successful scan of the same commit.
See [Git hooks and secret checks](GIT_HOOKS.md) for its configuration, setup, and limits.
The separate [CodeQL workflow](../.github/workflows/codeql.yml) does static security analysis. See [CodeQL](#codeql).

| Workflow                                      | Start                                                            | Result                                                                                                       |
| --------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [Tests](../.github/workflows/test.yml)        | Pull request, push to `master`, manual start, call from Release. | Formatting, lint, configuration and workflow checks, pull request rules, and application tests on three OSs. |
| [Build](../.github/workflows/build.yml)       | Manual start, call from Release.                                 | Type check, Vite build, `npm pack`, archive checks, and an archive bin run.                                  |
| [PR rules](../.github/workflows/pr-rules.yml) | Pull request, also after a change to the title or description.   | Branch name, description, commit messages, versions, and lockfile changes.                                   |
| [Release](../.github/workflows/release.yml)   | Manual start only.                                               | Tests, build, npm publication, Git tag, and GitHub Release.                                                  |

## Manual start

1. Open the repository on GitHub.
2. Open **Actions** and select the workflow.
3. Click **Run workflow**.
4. Select the branch.
5. Select the application in `app`. Select `all` for all applications.
6. Set `dry_run`. For Release, also set `skip_tests`.
7. Click **Run workflow**.

Only users with write access to the repository can start a workflow manually.

## Inputs

| Input        | Values                                  | Default |
| ------------ | --------------------------------------- | ------- |
| `app`        | `all` or a directory name from `apps/`. | `all`   |
| `dry_run`    | `true` or `false`.                      | `false` |
| `skip_tests` | `true` or `false`. Release only.        | `false` |

Release with the default values publishes to npm. Set `dry_run` to `true` for a check without publication.

Pushes to `master` start Tests with `app=all` and `dry_run=false`.
Pull requests start Tests with `dry_run=false` and test only the changed applications. See [Tests on pull requests](#tests-on-pull-requests).
On a pull request, the separate [PR rules workflow](../.github/workflows/pr-rules.yml) checks the branch name, description, commit messages, versions, and lockfile changes.
A change to the pull request title or description starts only PR rules again. Tests do not start for that change.
For this reason, an `edited` event does not make skipped `plan` or `repository` checks. A skipped check counts as successful and can hide a failed result of Tests. See [Enforced rules](ENFORCED_RULES.md).

The `plan` job of each workflow checks the input again with [scripts/ci/apps.mjs](../scripts/ci/apps.mjs).
It accepts only `all` or the exact directory name.
It does not accept a package name, a path, or a different letter case.

### Tests on pull requests

The `plan` job compares the pull request head with the merge base and selects the applications to test:

| Changed files                                                                                 | Tested applications      |
| --------------------------------------------------------------------------------------------- | ------------------------ |
| Only files in `apps/<directory>/`.                                                            | Only these applications. |
| `package-lock.json`, if only `apps/<directory>` or `apps/<directory>/node_modules/…` changed. | Only these applications. |
| Any other file, for example in `configs/`, `scripts/`, `.github/`, `docs/`, or root files.    | All applications.        |
| A directory in `apps/` that is not an application, for example a removed application.         | All applications.        |

A version step changes only the `apps/<directory>` entry of `package-lock.json`. Thus it does not start the tests of other applications.
A change to a shared dependency changes other lockfile entries and starts all tests.

The test matrix always contains all applications, so each `test (<app>, <os>, Node.js <version>)` check reports a result.
A job for an application that the pull request does not change skips its steps and succeeds.
Thus required status checks for all `test (…)` jobs do not block a pull request that changes only one application.
Each skipped job still starts a runner for some seconds. It always uses a Linux runner, also when its check name contains `macos-latest` or `windows-latest`.
Thus skipped jobs do not wait in the queue for macOS and Windows runners.

The `repository`, `pr-rules`, Secrets, and CodeQL checks run on each pull request without changes.
Pushes to `master`, manual starts, and calls from Release do not use this selection. They test the applications from `app`.

## Dry-run mode

| Workflow | `dry_run=true`                                                                                                                          |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Tests    | The workflow shows the selected applications. It does not install dependencies or run tests.                                            |
| Build    | The workflow builds, packs, and checks the archives. It does not upload workflow artifacts.                                             |
| Release  | The workflow runs tests and the build, and runs `npm publish --dry-run`. It does not publish, create a tag, or create a GitHub Release. |

A Release dry run gets no OIDC token and does not use the `npm-publish` environment.
It can start from any branch.

## Release

The Release workflow does these steps:

1. The `plan` job reads the version of each selected application.
2. It asks the npm registry for that exact version. Published versions are skipped.
3. If no version remains, the workflow stops after `plan`.
4. The Tests, Build, and Secrets workflows run. Tests and Build use the selected `app`.
   If `skip_tests` is `true`, Tests does not run. Build and Secrets always run.
5. If Build, Secrets, or a started Tests run does not succeed, publication does not start.
6. The `publish` job downloads the archive from Build and checks it again.
7. It publishes that archive with `npm publish --provenance --ignore-scripts`.
8. The `github-release` job creates the tag `<package>@<version>` on the tested commit.
9. It creates a GitHub Release and attaches the published archive.

Real publication is possible only from `refs/heads/master`.
Other branches stop in `plan` unless `dry_run` is `true`.
The workflow does not change versions.
Increase the version with the [version policy](PACKAGES.md#version-policy) and merge it to `master` first.

### npm trusted publishing

Publication uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers) with OIDC.
The repository does not store an npm token.
Do these steps once for each package on npmjs.com:

1. Open the package settings.
2. Add a trusted publisher of type GitHub Actions.
3. Set the owner to `se-panfilov` and the repository to `toolchain`.
4. Set the workflow filename to `release.yml`.
5. Set the environment to `npm-publish`.
6. After the first successful release, set publishing access to require trusted publishers and disallow tokens.

A new package must exist in the registry before you can add a trusted publisher.
Publish its first version manually with the application release command.

### The npm-publish environment

The `publish` job uses the GitHub environment `npm-publish`.
GitHub makes the environment automatically at the first use, without protection rules.
Configure it in **Settings → Environments → npm-publish**:

1. Add yourself as a required reviewer.
2. Limit deployment branches to `master`.

Then each real publication waits for manual approval.

### Recovery

The archive check compares the npm `dist.integrity` value with the built archive.
If a version is already published with the same archive, `publish` skips publication.
If a version is published with a different archive, the job stops. Increase the version.

If `github-release` fails after publication, use **Re-run failed jobs** in the same workflow run.
That run uses the same archive. A new workflow run skips the published version and does not create the GitHub Release.
In that case, create the tag and the release manually from the commit in the workflow summary.

After a network error during publication, examine the registry before a new start.

## Security controls

| Control                | Implementation                                                                                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Token permissions      | The default is `contents: read`. Release sets `{}` and gives each job only the necessary permissions. `npm run check:config` rejects `write` at the top level and `write-all` at each level.       |
| OIDC token             | Only the real `publish` job has `id-token: write`. It does not install dependencies or run builds.                                                                                                 |
| Write access to GitHub | Only `github-release` has `contents: write`. It does not install dependencies.                                                                                                                     |
| Checkout credentials   | All jobs use `persist-credentials: false`.                                                                                                                                                         |
| Actions                | Each action is pinned to a full commit SHA with the version in a comment.                                                                                                                          |
| Trigger events         | No `pull_request_target`, `workflow_run`, `issue_comment`, pull request review, or discussion events. `npm run check:config` rejects them. See [Workflow check](ENFORCED_RULES.md#workflow-check). |
| Input handling         | Inputs go to scripts through environment variables, not through `${{ }}` in shell text.                                                                                                            |
| Dependency scripts     | `npm ci`, `npm pack`, and `npm publish` use `--ignore-scripts`. No dependency cache is used.                                                                                                       |
| Archive checks         | Paths, entry types, package metadata, bin entry points, install scripts, and secret patterns are checked.                                                                                          |
| Archive identity       | The publish job compares the archive integrity with the value recorded by Build.                                                                                                                   |
| Concurrency            | Only one Release run is active at a time. A new run waits.                                                                                                                                         |
| Static analysis        | CodeQL checks source and workflows. Only its `analyze` job can upload results with `security-events`.                                                                                              |

Limits:

- The secret pattern check finds only common token and key formats. It does not prove that an archive has no secrets.
- Pull requests from forks run Tests with a read-only token and no secrets. They run the code from the pull request.
- The Linux test job downloads Git source from kernel.org and checks its SHA-256 value.
- Tests use only Node.js 26, the latest patch version. CI does not check the minimum engine version, such as Node.js 24.12.0 for reHistory. Check it locally before you change that requirement.
- GitHub-hosted runners and the pinned actions are trusted.
- The locked development dependencies run in the test and build jobs and are trusted. They can change the built archive. The `min-release-age` setting in `.npmrc` delays new dependency versions.
- The tag check runs after publication. If a tag with the same name points to a different commit, `github-release` stops after npm publication.
- Users with write access can start Release. Use the environment protection rules to add an approval step.
- `skip_tests=true` removes the application tests and the repository checks (formatting, lint, configuration, and workflow checks) from Release. Build still does the type check, the archive checks, and the archive bin run. Use it only for a commit that passed Tests before.

### Manual version pins

Dependabot updates only the actions in `uses:` and the npm packages. Update these pins manually, for example when a security release comes out:

| Pin                                  | Location                                                          | Check                   |
| ------------------------------------ | ----------------------------------------------------------------- | ----------------------- |
| Node.js for plan, build, and release | `.nvmrc`                                                          | Exact version `X.Y.Z`.  |
| Node.js for the Secrets workflow     | `node-version` in [secrets.yml](../.github/workflows/secrets.yml) | Exact version.          |
| Gitleaks                             | Download URL in [secrets.yml](../.github/workflows/secrets.yml)   | SHA-256 of the archive. |
| Git source for the Linux test job    | Download URL in [test.yml](../.github/workflows/test.yml)         | SHA-256 of the archive. |

`.nvmrc` sets the Node.js version and its npm version for the `publish` job, which has the OIDC token.
An exact version prevents an unreviewed change of the publication tools. `npm run check:config` rejects a version that is not exact.
Select a version that is at least 7 days old, as `min-release-age` in `.npmrc` requires for npm packages. A security release can be used earlier.
The npm version that comes with Node.js must be 11.5.1 or newer for trusted publishing.

## CodeQL

The CodeQL workflow analyzes TypeScript, JavaScript, and the GitHub Actions workflows.
It starts on pull requests, on pushes to `master`, once a week, and manually.
It uses the `security-extended` query suite and the [configuration file](../.github/codeql/codeql-config.yml).
Generated output, dependencies, and vendored skills are outside the analysis.
The workflow does not install dependencies or build the applications. It uses `build-mode: none`.
Only the `analyze` job has `security-events: write`. It needs this permission to upload results to GitHub.

The repository is public, so code scanning is available without a paid plan.
Do these steps once in the repository settings:

1. Open **Settings → Advanced Security** (the section can also be named **Code security**).
2. Find **CodeQL analysis**. Make sure that **default setup** is not enabled.
3. If default setup is enabled, select **Switch to advanced**, or disable it. GitHub rejects workflow results when default setup is enabled.
4. Merge the workflow to `master`. The first push run makes the baseline.
5. Open **Security → Code scanning** and examine the alerts.

Optional: to block pull requests with new alerts, add a branch ruleset for `master`.
Select **Require code scanning results** and the tool `CodeQL`.
Do this step only after the first analysis on `master` is complete.

A human decides how to handle each alert. Do not dismiss an alert without a recorded reason.
CodeQL does not replace the separate security review in AGENTS.md.

## Dependabot

The [Dependabot configuration](../.github/dependabot.yml) makes version update pull requests once a week, on Monday.

| Ecosystem        | Directory | Settings                                                                                                       |
| ---------------- | --------- | -------------------------------------------------------------------------------------------------------------- |
| `npm`            | `/`       | The root `package.json` and `package-lock.json` for all workspaces. Exact versions. Minor and patch in one PR. |
| `github-actions` | `/`       | The workflows in `.github/workflows/`. Full commit SHAs with a version comment. All updates in one PR.         |

- A new version must be 7 days old before Dependabot proposes it. A major npm version must be 14 days old. This agrees with `min-release-age` in `.npmrc`.
- Security updates do not wait. Enable them in **Settings → Advanced Security → Dependabot security updates**.
- Each ecosystem has a maximum of 5 open pull requests.
- Commit messages start with `chore(deps)` or `chore(deps-dev)`.

Dependabot pull requests go through the same Tests workflow as other pull requests.
The `pr-rules` job checks the lockfile, the npm registry source, the integrity values, install scripts, and `npm audit` for them.
Dependabot cannot change its `dependabot/` branch prefix or use the pull request template.
For this reason, `pr-rules` does not check the branch name and the description when both conditions are true:

- The pull request author is `dependabot[bot]`. GitHub sets this login, and a person cannot use it.
- The branch name starts with `dependabot/`.

A person with a `dependabot/` branch gets all checks. The commit, version, lockfile, and `npm audit` checks apply to Dependabot too. See [Enforced rules](ENFORCED_RULES.md).

A human examines each Dependabot pull request and merges it. Examine the release notes and the lockfile changes in the job summary.

## Add, remove, or rename an application

**CAUTION: Update all three workflows when you change the application list in `apps/`.**

Each workflow has its own `app` list under `workflow_dispatch.inputs.app.options`:

- [test.yml](../.github/workflows/test.yml)
- [build.yml](../.github/workflows/build.yml)
- [release.yml](../.github/workflows/release.yml)

The list starts with `all`. The application directory names follow in code point order, as `ls` with `LC_ALL=C` shows them.
GitHub does not let a workflow make choice values automatically.

| Change                | Necessary workflow change                                                                                                                    |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Add an application    | Add its directory name to the three lists.                                                                                                   |
| Remove an application | Remove its directory name from the three lists.                                                                                              |
| Rename the directory  | Replace the old name in the three lists. The package name and the Git tag prefix also change. Add the trusted publisher for the new package. |

Run this command after the change:

```sh
npm run check:workflows
```

The command compares the three lists with `apps/` and runs the tests for the workflow scripts.
The `plan` job of each workflow does the same comparison and stops on a difference.
`npm run check` also runs this command.

Each application must also have:

- A package name `tx-<lowercase-directory-name>`, as [AGENTS.md](../AGENTS.md) specifies.
- A version in the form `X.Y.Z`. Prerelease versions are not supported by the workflows.
- A `bin` object. Each entry point starts with `#!/usr/bin/env node`.
- The `build`, `typecheck`, `test`, and `start` scripts. The `start` script must accept `--help`.

## Local commands

```sh
npm run check:workflows
APP=reHistory OUT_DIR="$PWD/../release-check" node scripts/ci/package.mjs
```

The second command needs a completed build and `npm ci`. It packs the application and checks the archive.
Then it packs the runtime dependencies from the installed lockfile tree, installs everything offline without scripts in a temporary directory, and runs the bin.
`OUT_DIR` must be an absolute path that does not exist.
Do not run `scripts/ci/release.mjs` locally without `DRY_RUN=true`.
