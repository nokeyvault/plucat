# Terraform State File Viewer

> Read it without uploading it. Read a terraform.tfstate in your browser: resources, tainted and deposed instances, and which attributes hold credentials in plaintext.

- Canonical page: https://www.cloudopstoolkit.com/terraform-state-viewer/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A database password in state

Reported by attribute path only, and the value is never shown

```
{
  "version": 4,
  "serial": 1,
  "resources": [
    {
      "mode": "managed",
      "type": "aws_db_instance",
      "name": "main",
      "instances": [
        { "attributes": { "identifier": "main", "password": "REPLACE_ME" } }
      ]
    }
  ]
}
```

Produces: `TF_STATE_PLAINTEXT_SECRETS`

### A tainted instance

Destroyed and recreated on the next apply, with nothing in the configuration to explain it

```
{
  "version": 4,
  "serial": 1,
  "resources": [
    {
      "mode": "managed",
      "type": "aws_instance",
      "name": "web",
      "instances": [{ "tainted": true, "attributes": { "id": "i-1" } }]
    }
  ]
}
```

Produces: `TF_STATE_TAINTED`

## Common mistakes

### Assuming sensitive keeps a value out of state

**Why it goes wrong.** sensitive affects terminal output only. The plaintext value is written to state regardless, so anybody who can read the file can read every generated secret.

**Instead.** Protect read access to state as tightly as the secrets themselves: encrypted backend, restricted bucket or workspace, and rotate anything that has been in a less protected copy.

### Removing a deposed entry from state to stop the errors

**Why it goes wrong.** The object still exists in the cloud. Removing it from state means Terraform stops trying to destroy it and stops knowing about it, so it is billed forever with nothing tracking it.

**Instead.** Find out why the delete is being refused. Dependencies and deletion protection are the usual causes.

### Splitting a large state by team

**Why it goes wrong.** Plan time follows the number of instances, and team boundaries do not match dependency boundaries, so you get the same slow plans plus cross-state references.

**Instead.** Split by lifecycle: things that change together stay together. Join them with data sources.

## Others in Terraform

- [Terraform state mv Command Builder](https://www.cloudopstoolkit.com/terraform-state-mv-builder.md): Build terraform state mv commands with correct shell quoting, plus the backup command to run first, because state mv takes effect immediately.
- [Terraform Remote State Data Source Generator](https://www.cloudopstoolkit.com/terraform-remote-state-generator.md): Generate a terraform_remote_state data source from a backend block, and see why passing values through a parameter store is usually better.
- [Terraform Lock File Viewer](https://www.cloudopstoolkit.com/terraform-lock-file-viewer.md): Read .terraform.lock.hcl and find the missing platform hashes that make init fail on Linux after working on a Mac.
- [Terraform Plan JSON Viewer](https://www.cloudopstoolkit.com/terraform-plan-json-viewer.md): Read terraform show -json output: what is destroyed, which attribute forces each replacement, and the sensitive values the JSON does not redact.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
