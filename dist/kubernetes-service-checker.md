# Kubernetes Service Checker

> Will this Service have any endpoints?. Find out why a Kubernetes Service has no endpoints. Compares the selector against the pod template labels and names the key that is wrong.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-service-checker/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Selector does not match

The commonest reason a Service returns connection refused with nothing in the logs

```
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector:
    app: api
  ports:
    - port: 80
      targetPort: 8080
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  template:
    metadata:
      labels:
        app: web
```

Produces: `SVC_NO_ENDPOINTS`

### A working Service

Selector and pod labels agreeing, which is what the failing case should look like

```
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector:
    app: api
  ports:
    - port: 80
      targetPort: 8080
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  template:
    metadata:
      labels:
        app: api
```

Produces: `undefined`

## Common mistakes

### Debugging DNS when the endpoints are empty

**Why it goes wrong.** A Service with no matching pods resolves fine and refuses connections. The symptom looks like networking and the cause is a label typo.

**Instead.** kubectl get endpoints <service> first. Empty means the selector matched nothing.

### Expecting a Service to route to a not-ready pod

**Why it goes wrong.** Only pods passing their readiness probe are added to endpoints. A failing probe removes the pod silently, which looks like intermittent failure.

**Instead.** Check readiness before checking anything else in the network path.

### Using a headless Service by accident

**Why it goes wrong.** clusterIP: None gives DNS records per pod and no load balancing or virtual IP. Set unintentionally, clients connect to one pod forever.

**Instead.** Leave clusterIP unset unless you specifically want per-pod DNS.

## Others in Kubernetes

- [Kubernetes Label Selector Tester](https://www.cloudopstoolkit.com/kubernetes-label-selector-tester.md): Test a label selector against a set of objects and see exactly which key failed and why.
- [Kubernetes API Deprecation Checker](https://www.cloudopstoolkit.com/kubernetes-api-deprecation-checker.md): Paste your manifests, pick a target version, and see which objects stop applying and which break later.
- [Kubernetes API Version Checker](https://www.cloudopstoolkit.com/kubernetes-api-version-checker.md): Check every apiVersion in a manifest against a target cluster version.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes ServiceAccount Token Decoder](https://www.cloudopstoolkit.com/kubernetes-service-account-token-decoder.md): Decode a Kubernetes ServiceAccount token and see which account it belongs to, which pod it is bound to, and when it expires.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
