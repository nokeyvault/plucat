# GitHub Actions Workflow Linter

> Who else can run code with your secrets. Check a GitHub Actions workflow for script injection, pull_request_target running fork code with your secrets, and actions pinned to a movable ref.

- Canonical page: https://www.cloudopstoolkit.com/github-actions-linter/
- Category: CI and automation
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Fork code running with your secrets

pull_request_target runs in the base repository's context, so it has your secrets. Checking out the pull request head and building it hands them to whoever opened the pull request, with no approval step for a first-time contributor.

```
name: CI
on:
  pull_request_target:
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          persist-credentials: false
      - run: npm ci && npm test
```

Produces: `GHA-PR-TARGET-CHECKOUT`

### A pull request title as a shell command

The expression is substituted into the script before the shell parses it, so a title containing a semicolon and a command runs that command with the runner's token.

```
name: Greet
on:
  pull_request:
permissions:
  contents: read
concurrency:
  group: greet
jobs:
  greet:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - run: echo "Thanks for ${{ github.event.pull_request.title }}"
```

Produces: `GHA-SCRIPT-INJECTION`

### A third-party action on a movable tag

A tag is a pointer its author controls. The tj-actions compromise reached thousands of repositories by retagging, and every one was pinned this way.

```
name: Deploy
on:
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: deploy
jobs:
  deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: some-vendor/deploy-action@v2
```

Produces: `GHA-UNPINNED-ACTION`

### No timeout, so six hours is the limit

A hung job bills the full default. On a macOS runner at the ten times multiplier that is 3,600 charged minutes for one stuck run.

```
name: CI
on:
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: ci
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - run: npm test
```

Produces: `GHA-NO-TIMEOUT`

## Common mistakes

### Checking out the pull request head under `pull_request_target`

**Why it goes wrong.** That trigger runs with the base repository's secrets and a writable token by design. Checking out the fork's code and running anything from it hands those secrets to whoever opened the pull request, with no approval step.

**Instead.** Split it: a `pull_request` workflow builds untrusted code with no secrets, and a `pull_request_target` workflow only reads the result and never checks out the head.

### Interpolating event data straight into `run:`

**Why it goes wrong.** `${{ }}` is substituted into the script before the shell parses it, so a pull request title containing a semicolon and a command executes that command. Titles, bodies, comments and branch names are all written by strangers.

**Instead.** Pass it through `env:` and reference `"$VAR"` quoted. The shell never re-parses an environment value.

### Pinning a third-party action to a tag

**Why it goes wrong.** A tag is a pointer its author can move. The tj-actions/changed-files compromise reached thousands of repositories by retagging, and every one was pinned exactly as the documentation suggests.

**Instead.** Pin to a full 40 character commit SHA with the version in a trailing comment. Dependabot updates SHA pins.

### Leaving the `permissions` block out

**Why it goes wrong.** The token then gets the repository or organisation default, which on anything created before 2023 is read and write on every scope. The same workflow is therefore safe in one repository and not in another.

**Instead.** Declare `contents: read` at the top and add exactly what each job needs at the job level.

### Omitting `timeout-minutes`

**Why it goes wrong.** The default limit is six hours. A hung test or a network call with no deadline bills 360 minutes, which on a macOS runner is 3,600 charged minutes for one stuck job.

**Instead.** Set it a little above the job's normal duration. Ten to twenty minutes suits most builds.

## Related, and why

| Tool | Why |
|---|---|
| [GitHub Actions Minutes and Cost Calculator](https://www.cloudopstoolkit.com/github-actions-minutes-calculator.md) | if the question is the bill rather than the security, because a timeout and a concurrency group are what that costs |

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
