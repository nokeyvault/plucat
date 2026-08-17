# Terraform Lock File Viewer

> Why CI fails and your laptop does not. Read .terraform.lock.hcl and find the missing platform hashes that make init fail on Linux after working on a Mac.

- Canonical page: https://www.cloudopstoolkit.com/terraform-lock-file-viewer/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Locally computed hashes only

Tied to the machine that ran init, so another platform fails the checksum

```
provider "registry.terraform.io/hashicorp/aws" {
  version     = "5.31.0"
  constraints = "~> 5.0"
  hashes      = ["h1:abc"]
}
```

Produces: `TF_LOCK_NO_ZH`

### A version its own constraint excludes

The constraint was tightened without re-running init, so the two disagree

```
provider "registry.terraform.io/hashicorp/aws" {
  version     = "4.67.0"
  constraints = "~> 5.0"
  hashes      = ["zh:abc", "h1:def"]
}
```

Produces: `TF_LOCK_OUTSIDE_CONSTRAINT`

## Common mistakes

### Gitignoring the lock file

**Why it goes wrong.** It is the record of which provider versions were actually used. Without it two people applying the same configuration can get different providers, and nothing shows why the results differ.

**Instead.** Commit it. Check that .gitignore says .terraform/ with a trailing slash rather than .terraform*.

### Running init on one OS and expecting CI to work

**Why it goes wrong.** init records h1 hashes only for the platform it ran on, so a Linux runner reading a Mac-written lock file fails the checksum. The error looks like a supply-chain warning.

**Instead.** Run terraform providers lock with a -platform flag for every platform you use, and commit the result.

### Deleting the lock file to fix a checksum error

**Why it goes wrong.** It removes the evidence and the pinning at once, so the next init silently selects whatever is newest and the problem comes back on the next machine.

**Instead.** Add the missing platform with terraform providers lock -platform=... instead.

## Others in Terraform

- [Terraform State File Viewer](https://www.cloudopstoolkit.com/terraform-state-viewer.md): Read a terraform.tfstate in your browser: resources, tainted and deposed instances, and which attributes hold credentials in plaintext.
- [Terraform Plan JSON Viewer](https://www.cloudopstoolkit.com/terraform-plan-json-viewer.md): Read terraform show -json output: what is destroyed, which attribute forces each replacement, and the sensitive values the JSON does not redact.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
