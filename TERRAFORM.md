# Terraform tools

The Terraform candidate list with measured status.

**`@cdktf/hcl2json` is the load-bearing dependency**, a WASM build of the Go
HCL parser, and it saves hand-writing an HCL2 parser. It is the same WASM the
Docker set needs for Buildx bake files, so whichever set is built first should
build the wrapper and the other should reuse it. A few hundred KB, so
lazy-load it per page.

**Plan JSON is the highest-leverage input.** The schema is versioned and
documented, and one parser feeds six pages: plan viewer, plan diff, drift
analyzer, change summary, cost estimator and state explorer.

**State and plan files routinely contain unencrypted secrets.** This is the
strongest argument for the whole site's zero-network-calls design, and on
these pages it belongs above the fold rather than in a footnote.

**OpenTofu is worth covering rather than ignoring.** The fork means Terraform
queries increasingly have two answers.

**The count above says 0 done, and that is literally true for this list, but
/terraform-scanner/ is already live** as the Terraform Validator and
Formatter. It is not a row here because the HCL syntax validator row is a
decision about whether to extend it or build alongside it.

**34 done, 38 ready to build, 2 blocked on a decision, 0 declined, 74 total.**

Status is measured, not typed: a tool counts as done only when
`src/pages/<slug>.astro` exists AND the registry carries the slug as `live`.
Anything where those two disagree is flagged BROKEN, because that combination
has already shipped here once as six registry entries pointing at no page, so
the hub and the sitemap linked to nothing.

Regenerate rather than editing a row by hand:

```bash
node scripts/roadmap-status.mjs
```

### Converters (0 of 11 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| done | HCL to JSON converter (.tf to .tf.json) | `/hcl-to-json-converter/` | Built 2026-07-30 on the EXISTING `hcl.ts`. `@cdktf/hcl2json` was NOT needed and was never installed |
| done | .tfvars to JSON converter | `/tfvars-to-json-converter/` | Built 2026-07-30 with a small literal parser in `terraform-migrate.ts`. `@cdktf/hcl2json` was NOT needed and was never installed. YAML output was dropped: nobody feeds YAML to Terraform |
| done | .tfvars to TF_VAR_ env vars | `/tfvars-to-env-vars/` | Built 2026-07-30 |
| pending | CloudFormation to Terraform | `/cloudformation-to-terraform/` |  |
| pending | ARM template to Terraform | `/arm-template-to-terraform/` |  |
| pending | Kubernetes YAML to Terraform | `/kubernetes-yaml-to-terraform/` |  |
| pending | Docker Compose to Terraform | `/docker-compose-to-terraform/` |  |
| done | count to for_each refactorer | `/terraform-count-to-foreach/` | Built 2026-07-30. Emits the `moved` blocks and REFUSES the conditional-count idiom |
| done | Resource blocks to import blocks | `/terraform-import-block-generator/` | Built 2026-07-30, with an id-format table for ~35 common types |
| done | Terraform to OpenTofu migration checker | `/terraform-to-opentofu-migration/` | Built 2026-07-30 |
| pending | State version upgrade inspector | `/terraform-state-version-converter/` |  |

### Encoders / Decoders (0 of 8 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| done | State file viewer (terraform.tfstate) | `/terraform-state-viewer/` | Built 2026-07-30. Secrets reported by PATH, never by value. state routinely contains unencrypted secrets. This is the strongest zero-network-calls argument on the whole site: put the never-leaves-your-browser line above the fold, not in the footer |
| done | Plan JSON viewer (terraform show -json) | `/terraform-plan-json-viewer/` | Built 2026-07-30 in `terraform-json.ts`. Drift is covered here too. build ONE plan-JSON parser and ship six pages off it: this, the diff viewer, the drift analyzer, the change summary, the cost estimator and the state explorer. resource_changes[].change.actions gives create/update/delete/replace directly |
| done | Lock file viewer (.terraform.lock.hcl) | `/terraform-lock-file-viewer/` | Built 2026-07-30. Headline finding is missing `zh:` hashes |
| done | Resource address parser / builder | `/terraform-resource-address-parser/` | Built 2026-07-30 |
| done | Version constraint parser (~>, >=, !=) | `/terraform-version-constraint-parser/` | Built 2026-07-30. Exports `satisfiesConstraint`, reused by the lock file viewer |
| pending | Module source string parser | `/terraform-module-source-parser/` |  |
| pending | base64gzip encoder / decoder | `/terraform-base64gzip-decoder/` | native CompressionStream, no dependency |
| done | Backend config decoder | `/terraform-backend-config-decoder/` | Built 2026-07-30 |

### Generators (0 of 14 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| done | Provider block generator | `/terraform-provider-block-generator/` | Built 2026-07-30, with a ~40 entry provider source table |
| pending | Backend config generator (S3/GCS/azurerm/HTTP) | `/terraform-backend-generator/` |  |
| pending | Module scaffold generator | `/terraform-module-generator/` |  |
| done | variables.tf generator | `/terraform-variables-generator/` | Built 2026-07-30, with type inference labelled as a guess |
| done | outputs.tf generator | `/terraform-outputs-generator/` | Built 2026-07-30 |
| done | dynamic block generator | `/terraform-dynamic-block-generator/` | Built 2026-07-30. Leads with the iterator name |
| pending | lifecycle block builder | `/terraform-lifecycle-block-generator/` |  |
| done | moved block generator | `/terraform-moved-block-generator/` | Built 2026-07-30. Cycles, type changes and redundant module moves flagged |
| done | Precondition / postcondition generator | `/terraform-check-block-generator/` | Built 2026-07-30. Leads with `check` being a warning |
| done | .gitignore for Terraform | `/terraform-gitignore-generator/` | Built 2026-07-30 as a checker AND generator |
| pending | CI workflow generator (Actions / GitLab) | `/terraform-ci-workflow-generator/` |  |
| done | Atlantis config generator | `/atlantis-yaml-generator/` | Built 2026-07-30. Leads with `when_modified` |
| pending | terraform-docs config generator | `/terraform-docs-config-generator/` |  |
| done | Remote state data source generator | `/terraform-remote-state-generator/` | Built 2026-07-30. Leads with the whole-state access cost |

### Validators / Linters (0 of 9 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| pending | HCL syntax validator | `/hcl-validator/` | **Decision needed.** /terraform-scanner/ already ships as the Terraform Validator and Formatter. Decide whether this is a separate syntax-only page or a rename and extension of that one, before building a second page competing for the same query |
| done | Terraform linter (tflint-style rules) | `/terraform-linter/` | Built 2026-07-30, scoped to unused and undeclared declarations. Security rules stay in `/terraform-scanner/` |
| pending | Security linter (open SGs, public buckets, plaintext secrets) | `/terraform-security-linter/` |  |
| done | Naming convention validator | `/terraform-naming-convention-validator/` | Built 2026-07-30 |
| done | Variables to tfvars completeness checker | `/terraform-variables-checker/` | Built 2026-07-30 |
| pending | Version constraint tester | `/terraform-version-constraint-tester/` |  |
| done | Deprecated syntax checker (by version) | `/terraform-deprecation-checker/` | Built 2026-07-30, nine rules |
| done | Module source validator | `/terraform-module-source-validator/` | Built 2026-07-30 |
| pending | State file integrity checker | `/terraform-state-validator/` |  |

### Calculators / Planners (0 of 7 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| done | cidrsubnet / cidrhost calculator | `/terraform-cidrsubnet-calculator/` | Built 2026-07-30, IPv4 exact. IPv6 is declined in the output rather than approximated. cidrsubnet(prefix, newbits, netnum) extends the prefix and sets the new bits to netnum. IPv6 needs BigInt |
| pending | VPC subnet plan generator | `/terraform-vpc-subnet-planner/` | **Decision needed.** /vpc-subnet-planner/ already exists in the general category. Either this one earns its slug by emitting HCL and cidrsubnet calls rather than a plain table, or it is a tab on the existing page. Two near-identical planners competing for the same query is the failure mode to avoid |
| pending | Plan change summary | `/terraform-plan-summary/` |  |
| done | count / for_each expansion calculator | `/terraform-resource-count-calculator/` | Built 2026-07-30, evaluating the expressions for real |
| pending | Cost estimator (from plan JSON) | `/terraform-cost-estimator/` | no pricing API from a browser, no CORS. Curated dated dataset for the top ~50 resource types, labelled an estimate |
| pending | Apply duration and parallelism estimator | `/terraform-parallelism-calculator/` |  |
| pending | State file size analyzer | `/terraform-state-size-analyzer/` |  |

### Viewers / Analyzers (0 of 7 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| pending | Plan diff viewer | `/terraform-plan-diff-viewer/` |  |
| pending | Dependency graph viewer (from terraform graph DOT) | `/terraform-graph-viewer/` | real graphs are enormous. Default to collapsing modules and let people expand. DiagramGraph may not scale here; measure before reaching for a WASM Graphviz |
| pending | Module dependency visualizer | `/terraform-module-graph-viewer/` |  |
| pending | State resource explorer | `/terraform-state-explorer/` |  |
| pending | State diff (two state files) | `/terraform-state-diff/` |  |
| pending | Drift analyzer (plan JSON to drift-only view) | `/terraform-drift-analyzer/` |  |
| pending | Provider version matrix viewer | `/terraform-provider-version-viewer/` |  |

### Testers / Builders (0 of 9 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| done | HCL function playground | `/terraform-function-tester/` | Built 2026-07-30 on `hcl-expr.ts`, a full evaluator. ~60 functions; impure ones refused by name. the flagship page of the set. No browser terraform console exists and people want one constantly. Implement the ~40 that matter by hand and state plainly which are unsupported: a tool that silently gets timeadd wrong is worse than one that says not implemented |
| done | templatefile / template tester | `/terraform-templatefile-tester/` | Built 2026-07-30, with the `%{ if }` and `%{ for }` directives and the `~` markers |
| done | for expression tester | `/terraform-for-expression-tester/` | Built 2026-07-30. Leads with duplicate keys |
| pending | regex / regexall tester (Go RE2) | `/terraform-regex-tester/` | third RE2-vs-JS page after the Java-regex and JSONPath testers. Time to write one shared regex-dialect-differences explainer all three link to |
| done | Interpolation and type conversion tester | `/terraform-interpolation-tester/` | Built 2026-07-30 |
| pending | CLI command builder | `/terraform-command-builder/` |  |
| pending | terraform import command builder | `/terraform-import-command-builder/` |  |
| done | terraform state mv command builder | `/terraform-state-mv-builder/` | Built 2026-07-30. Points at `moved` blocks first |
| done | Workspace / target flag builder | `/terraform-target-flag-builder/` | Built 2026-07-30. Covers `-replace` too |

### Reference pages (0 of 9 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| pending | Built-in function reference | `/terraform-function-reference/` |  |
| pending | Meta-argument reference | `/terraform-meta-arguments-reference/` |  |
| pending | Error message reference | `/terraform-error-reference/` |  |
| pending | CLI cheat sheet | `/terraform-cli-cheat-sheet/` |  |
| pending | State command reference | `/terraform-state-command-reference/` |  |
| pending | count vs for_each guide | `/terraform-count-vs-foreach/` |  |
| pending | Moving and renaming resources guide | `/terraform-moved-block-guide/` |  |
| pending | Version constraint syntax guide | `/terraform-version-constraints/` |  |
| pending | Terraform vs OpenTofu comparison | `/terraform-vs-opentofu/` |  |
