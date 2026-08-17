# Terraform Remote State Data Source Generator

> It grants read of the whole state. Generate a terraform_remote_state data source from a backend block, and see why passing values through a parameter store is usually better.

- Canonical page: https://www.cloudopstoolkit.com/terraform-remote-state-generator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An S3 backend

Mirrored into a data source, with the whole-state access cost stated first

```
terraform {
  backend "s3" {
    bucket = "my-state"
    key    = "network/terraform.tfstate"
    region = "eu-west-1"
  }
}
```

Produces: `TF_REMOTE_STATE_READS_EVERYTHING`

### A local backend

Works on the machine that has both directories, and nowhere else

```
terraform {
  backend "local" {
    path = "terraform.tfstate"
  }
}
```

Produces: `TF_REMOTE_STATE_LOCAL`

## Common mistakes

### Using remote state to pass two values between configurations

**Why it goes wrong.** The consumer gets read access to the entire producing state, which includes every generated secret in it. The convenience is real and so is the exposure.

**Instead.** Publish the values to a parameter store and read those instead. With HCP Terraform, use tfe_outputs.

### Omitting the workspace argument when the producer uses workspaces

**Why it goes wrong.** The data source reads the default workspace, succeeds, and returns another environment's values. Nothing warns you.

**Instead.** Add workspace = terraform.workspace, or use an explicit key per environment.

### Removing an output another configuration reads

**Why it goes wrong.** The consumer's plan fails on an unsupported attribute, and the error does not name the configuration that changed.

**Instead.** Treat any output another configuration reads as a public interface with a deprecation period.

## Others in Terraform

- [Terraform state mv Command Builder](https://www.cloudopstoolkit.com/terraform-state-mv-builder.md): Build terraform state mv commands with correct shell quoting, plus the backup command to run first, because state mv takes effect immediately.
- [Terraform State File Viewer](https://www.cloudopstoolkit.com/terraform-state-viewer.md): Read a terraform.tfstate in your browser: resources, tainted and deposed instances, and which attributes hold credentials in plaintext.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
