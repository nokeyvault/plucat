# Terraform Plan JSON Viewer

> It is not redacted. Read terraform show -json output: what is destroyed, which attribute forces each replacement, and the sensitive values the JSON does not redact.

- Canonical page: https://www.cloudopstoolkit.com/terraform-plan-json-viewer/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A forced replacement

replace_paths names the attribute the provider cannot change in place

```
{
  "resource_changes": [
    {
      "address": "aws_instance.web",
      "change": {
        "actions": ["delete", "create"],
        "replace_paths": [["instance_type"]]
      }
    }
  ]
}
```

Produces: `TF_PLAN_REPLACE_BECAUSE`

### A sensitive value in the JSON

The readable plan would print (sensitive value); this document carries it

```
{
  "resource_changes": [
    {
      "address": "aws_db_instance.main",
      "change": {
        "actions": ["update"],
        "after": { "password": "REPLACE_ME" },
        "after_sensitive": { "password": true }
      }
    }
  ]
}
```

Produces: `TF_PLAN_SENSITIVE_NOT_REDACTED`

### A destroy

Not reversible by re-running apply, and prevent_destroy is the only guard

```
{
  "resource_changes": [
    {
      "address": "aws_db_instance.main",
      "change": { "actions": ["delete"] }
    }
  ]
}
```

Produces: `TF_PLAN_DESTROY`

## Common mistakes

### Archiving plan JSON as a build artifact

**Why it goes wrong.** The JSON is not redacted. Every sensitive value the plan touched is in it in plaintext, and build artifacts are usually readable by everyone with repository access.

**Instead.** Archive the human-readable plan output, which is redacted, or nothing at all. Treat any plan JSON already stored as leaked and rotate what it contained.

### Reading a replacement as an update

**Why it goes wrong.** delete and create together is a replacement. The object is destroyed and a new one created with a new id, so dependents change and any data on it goes.

**Instead.** Check replace_paths for the attribute forcing it, and decide whether that change is worth the replacement.

### Ignoring the resource_drift section

**Why it goes wrong.** Drift is reported separately from planned changes, so a plan can show no changes and still be about to overwrite something changed outside Terraform.

**Instead.** Read drift as well as changes. Bring deliberate console changes into the configuration, and use ignore_changes where another controller owns the field.

## Others in Terraform

- [Terraform tfvars to JSON Converter](https://www.cloudopstoolkit.com/tfvars-to-json-converter.md): Convert a .tfvars file to terraform.tfvars.json. The JSON form is loaded after the HCL form, so leaving both in place changes which values apply.
- [Terraform Lock File Viewer](https://www.cloudopstoolkit.com/terraform-lock-file-viewer.md): Read .terraform.lock.hcl and find the missing platform hashes that make init fail on Linux after working on a Mac.
- [Terraform State File Viewer](https://www.cloudopstoolkit.com/terraform-state-viewer.md): Read a terraform.tfstate in your browser: resources, tainted and deposed instances, and which attributes hold credentials in plaintext.
- [Terraform HCL to JSON Converter](https://www.cloudopstoolkit.com/hcl-to-json-converter.md): Convert Terraform HCL to its JSON syntax, with the expressions that become strings named rather than silently changed.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
