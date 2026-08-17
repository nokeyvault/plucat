# Terraform Provider Block Generator

> docker is not hashicorp/docker. Generate required_providers and provider blocks from the resource types in your Terraform, with the providers that are not published by HashiCorp named.

- Canonical page: https://www.cloudopstoolkit.com/terraform-provider-block-generator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A configuration using the Docker provider

docker is kreuzwerker/docker, so omitting source makes init fail confusingly

```
resource "docker_container" "app" {
  name = "app"
}
```

Produces: `TF_PROVIDER_NOT_HASHICORP`

### A resource pinned to an aliased provider

The alias needs its own provider block, and a module needs it passed explicitly

```
resource "aws_s3_bucket" "eu" {
  provider = aws.eu_west
  bucket   = "eu"
}
```

Produces: `TF_PROVIDER_ALIAS_REQUIRED`

## Common mistakes

### Leaving source off a provider that is not HashiCorp's

**Why it goes wrong.** Terraform looks for hashicorp/NAME, which for docker, kubectl, mysql and several others is either absent or an abandoned namesake. The error looks like a registry or network fault.

**Instead.** Always write the source. docker is kreuzwerker/docker.

### Expecting a module to inherit an aliased provider

**Why it goes wrong.** Inheritance covers the default provider only. An alias has to be passed in, and the module validates fine on its own, so the failure appears at the call site.

**Instead.** Pass it: providers = { aws = aws.eu_west } in the module block.

### Putting a provider block inside a reusable module

**Why it goes wrong.** The caller loses control of the region and the credentials, and the module cannot be used twice against different accounts.

**Instead.** Declare required_providers in the module and configure the provider in the root module.

## Others in Terraform

- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform moved Block Generator](https://www.cloudopstoolkit.com/terraform-moved-block-generator.md): Generate Terraform moved blocks from old and new addresses, with the cycles, type changes and redundant module moves that Terraform rejects flagged first.
- [Terraform Import Block Generator](https://www.cloudopstoolkit.com/terraform-import-block-generator.md): Turn resource blocks into Terraform import blocks, with the id format named for each type. An SQS queue imports by URL, an IAM role by name.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
