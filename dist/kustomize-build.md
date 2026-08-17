# Kubernetes Kustomize Build

> Transformers run in kustomize's order. Build a Kubernetes kustomization and see the result. Transformers run in kustomize's fixed order, not the order you wrote them.

- Canonical page: https://www.cloudopstoolkit.com/kustomize-build/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A kustomization with no resources file

What kustomize build would do, and what it cannot resolve without the referenced files

```
resources:
  - deployment.yaml
namePrefix: prod-
commonLabels:
  env: prod
```

Produces: `KZM001`

### Patches and generators

The order transformations apply in, which is fixed and not the order you write them

```
resources:
  - base
images:
  - name: api
    newTag: 1.2.3
configMapGenerator:
  - name: settings
    literals:
      - LOG_LEVEL=debug
```

Produces: `undefined`

## Common mistakes

### Expecting patches to apply in the order written

**Why it goes wrong.** Kustomize has a fixed transformer order: generators, then transformers, then patches, then name and label transformers. Your file order does not change it.

**Instead.** Read the ordering rather than inferring it from the file.

### Using commonLabels on an existing Deployment

**Why it goes wrong.** It adds labels to spec.selector too, which is immutable. The apply fails and the fix is to recreate the Deployment.

**Instead.** Use labels with includeSelectors: false, or set the selector once and never change it.

### Referencing a resource file that is not committed

**Why it goes wrong.** kustomize build fails on a missing path, and in CI that surfaces as a build error rather than a missing file.

**Instead.** Keep resources relative and committed.

## Others in Kubernetes

- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes StatefulSet Generator](https://www.cloudopstoolkit.com/kubernetes-statefulset-generator.md): Generate a StatefulSet with its volume claim template and the headless Service it requires.
- [Kubernetes imagePullSecret Generator](https://www.cloudopstoolkit.com/kubernetes-image-pull-secret-generator.md): Build a Kubernetes imagePullSecret that works. Docker Hub must be written as https://index.docker.io/v1/ and nothing else, or the pull is anonymous.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
