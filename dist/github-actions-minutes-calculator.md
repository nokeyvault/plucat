# GitHub Actions Minutes and Cost Calculator

> macOS is ten Linux minutes. Work out GitHub Actions minutes and cost, with the platform multiplier and the per-job rounding that bills a twenty second job as a full minute.

- Canonical page: https://www.cloudopstoolkit.com/github-actions-minutes-calculator/
- Category: CI and automation
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### A macOS matrix leg

The same work as the Linux run, at ten times the charged minutes. The multiplier applies to the included allowance as well as the price, so it is not a rate that softens at volume.

```
plan: team
runs-per-month: 600
jobs-per-run: 3
minutes-per-job: 4
runner: macos
```

Produces: `GHA-MULTIPLIER`

### Ten short jobs, ten billed minutes

Rounding is per job, so twenty second jobs each bill a full minute. The same work in one job would bill a fraction of this.

```
plan: team
runs-per-month: 500
jobs-per-run: 10
minutes-per-job: 0.4
runner: linux
```

Produces: `GHA-ROUNDING`

### Comfortably inside the allowance

A modest Linux workload on Team. Adding one Windows leg would double these minutes and one macOS leg would multiply them by ten.

```
plan: team
runs-per-month: 100
jobs-per-run: 2
minutes-per-job: 3
runner: linux
```

Produces: `GHA-WITHIN-ALLOWANCE`

### A public repository

Standard runners cost nothing on a public repository, whatever the platform. Larger runners are billed even there and draw on no allowance.

```
plan: public
runs-per-month: 5000
jobs-per-run: 4
minutes-per-job: 8
runner: macos
```

Produces: `GHA-PUBLIC-FREE`

## Common mistakes

### Assuming a matrix costs its leg count

**Why it goes wrong.** Minutes are multiplied by platform: Linux 1, Windows 2, macOS 10. A three-platform matrix is thirteen times a Linux run, not three, and the multiplier applies to the included allowance as well as the price.

**Instead.** Run linting, unit tests and builds on Linux, and reserve the other platforms for what genuinely needs them.

### Splitting work into many short parallel jobs

**Why it goes wrong.** Billing rounds UP per job. Ten twenty-second jobs bill as ten minutes where the same work in one job bills as four.

**Instead.** Split for wall-clock time when the pieces are minutes long. Below a minute each, splitting costs money and saves nothing.

### Optimising the runner before the run count

**Why it goes wrong.** The cheapest minutes are the ones that never run. Superseded pushes, pull requests running twice because `push` has no branch filter, and hung jobs billing the full six hours usually outweigh any runner change.

**Instead.** Add a `concurrency` group, filter the `push` trigger to the branches you merge into, and set `timeout-minutes`.

### Expecting larger runners to draw on the included allowance

**Why it goes wrong.** They do not. Larger runners are billed from the first minute, on public repositories as well as private ones, and standard runners are free on public repositories entirely.

**Instead.** Check which runner class a job uses before reading any allowance figure.

### Estimating the run count instead of reading it

**Why it goes wrong.** Every number here multiplies, so an error in the run count is an error in the answer of the same proportion.

**Instead.** Take runs, jobs and minutes from the Actions usage report rather than from memory.

## Related, and why

| Tool | Why |
|---|---|
| [GitHub Actions Workflow Linter](https://www.cloudopstoolkit.com/github-actions-linter.md) | because the cheapest minutes are the ones you do not run, and a missing timeout or concurrency group is where they go |

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
