# Terraform Backend Config Decoder

> Is state actually locked?. Read a Terraform backend block and find the missing state lock, the absent encryption, and the interpolation that can never work.

- Canonical page: https://www.cloudopstoolkit.com/terraform-backend-config-decoder/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### No state locking

Two concurrent applies overwrite each other, and nothing reports it until resources go missing

```
terraform {
  backend "s3" {
    bucket  = "my-state"
    key     = "prod/terraform.tfstate"
    region  = "eu-west-1"
    encrypt = true
  }
}
```

Produces: `TF-BACKEND-S3-NO-LOCK`

### A variable in the backend

The backend is initialised before variables exist, so this can never work and the error names the variable

```
terraform {
  backend "s3" {
    bucket = var.state_bucket
    key    = "prod/terraform.tfstate"
  }
}
```

Produces: `TF-BACKEND-INTERPOLATION`

## Common mistakes

### Interpolating a value in the backend block

**Why it goes wrong.** The backend is initialised before variables, locals and data sources exist. This is not an ordering problem with a fix, the expression language is simply unavailable at that point.

**Instead.** Use partial configuration: omit the value and pass -backend-config at init, or a per-environment backend config file.

### Configuring S3 state with no lock

**Why it goes wrong.** Two concurrent applies both read the same state and the second overwrites the first, leaving state that does not describe reality. Nothing reports it at the time.

**Instead.** Set use_lockfile = true, or dynamodb_table on older setups. Not optional once more than one person or pipeline runs apply.

### Assuming sensitive keeps a value out of state

**Why it goes wrong.** sensitive controls terminal output only. The plaintext value is written to state regardless, so anyone who can read state can read every secret.

**Instead.** Restrict read access to state as tightly as you would to the secrets themselves, and enable encryption at rest.

## Others in Terraform

- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.
- [Terraform Unused Declaration Linter](https://www.cloudopstoolkit.com/terraform-linter.md): Find Terraform variables, locals and data sources that are declared and never used, plus references with no declaration behind them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
