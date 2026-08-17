# Kubernetes Multi-Document YAML Splitter

> One file per object, in apply order. Split a multi-document manifest into one file per object, with the original text preserved comment for comment.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-yaml-splitter/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Two objects with the same name

A duplicate that apply will silently resolve to whichever came last

```
apiVersion: v1
kind: Service
metadata:
  name: api
---
apiVersion: v1
kind: Service
metadata:
  name: api
```

Produces: `K8S_SPLIT_DUPLICATE`

### A multi-document file

One file split into the files kubectl apply -f would treat separately

```
apiVersion: v1
kind: Service
metadata:
  name: api
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
```

Produces: `undefined`

## Common mistakes

### Leaving two objects with the same kind and name

**Why it goes wrong.** kubectl apply processes documents in order and the last one wins, silently.

**Instead.** Split and check for duplicates before applying.

### Using --- inside a literal block

**Why it goes wrong.** A --- inside a block scalar is content, not a separator, and a naive splitter breaks the document.

**Instead.** Split with a YAML parser, not a string split.

### Assuming apply order matches file order

**Why it goes wrong.** kubectl does not sort by dependency. A Deployment referencing a ConfigMap defined later in the same file still applies first.

**Instead.** Apply in dependency order, or rely on the controller retrying.

## Others in Kubernetes

- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.
- [Kubernetes Manifest Diff](https://www.cloudopstoolkit.com/kubernetes-manifest-diff.md): Compare two sets of Kubernetes manifests by meaning, not by text. Key order and fields the cluster wrote itself are ignored.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
