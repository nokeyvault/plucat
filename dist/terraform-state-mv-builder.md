# Terraform state mv Command Builder

> No plan, no undo. Build terraform state mv commands with correct shell quoting, plus the backup command to run first, because state mv takes effect immediately.

- Canonical page: https://www.cloudopstoolkit.com/terraform-state-mv-builder/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A move with a for_each key

Brackets and quotes both need shell quoting, or Terraform receives a different address

```
aws_instance.web[0] -> aws_instance.web["primary"]
```

Produces: `TF_STATEMV_QUOTING`

### Two moves at once

They run in sequence against the result of the last one, so ordering matters

```
aws_instance.a -> aws_instance.b
aws_instance.c -> aws_instance.d
```

Produces: `TF_STATEMV_ORDER_MATTERS`

## Common mistakes

### Running state mv against a remote backend without a copy

**Why it goes wrong.** Terraform writes a local .backup file only for a local backend. With S3 or GCS there is nothing to go back to, and the command has already taken effect.

**Instead.** Run terraform state pull > backup.tfstate first. It is the only recovery route.

### Reaching for state mv on Terraform 1.1 or later

**Why it goes wrong.** It runs once on one machine, against one state, with no plan and no record in version control. Everyone else's state has to be done by hand.

**Instead.** Use a moved block unless you are on an older version or moving between two state files.

### Treating a list of moves as independent

**Why it goes wrong.** They run in order against the result of the previous one, so an address that is both a source and a destination moves twice.

**Instead.** Check for that overlap and break it with a temporary name.

## Others in Terraform

- [Terraform target Flag Builder](https://www.cloudopstoolkit.com/terraform-target-flag-builder.md): Build quoted terraform -target and -replace flags from a list of addresses, with the reason Terraform calls targeting an escape hatch.
- [Terraform Remote State Data Source Generator](https://www.cloudopstoolkit.com/terraform-remote-state-generator.md): Generate a terraform_remote_state data source from a backend block, and see why passing values through a parameter store is usually better.
- [Terraform State File Viewer](https://www.cloudopstoolkit.com/terraform-state-viewer.md): Read a terraform.tfstate in your browser: resources, tainted and deposed instances, and which attributes hold credentials in plaintext.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
