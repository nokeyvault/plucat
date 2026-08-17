# Kubernetes Ingress to Gateway API

> Which annotations silently stop working. Convert a Kubernetes Ingress to Gateway API, with every controller annotation classified: direct equivalent, filter, or no equivalent at all.

- Canonical page: https://www.cloudopstoolkit.com/ingress-to-gateway-api/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An nginx rewrite annotation

Which annotations have a Gateway API equivalent and which do not translate

```
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /
spec:
  rules:
    - host: example.com
      http:
        paths:
          - path: /api
            pathType: Prefix
            backend:
              service:
                name: api
                port:
                  number: 80
```

Produces: `GW_REWRITE_SEMANTICS`

### A plain Ingress

A host and path with no controller annotations, which translates cleanly

```
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
spec:
  ingressClassName: nginx
  rules:
    - host: example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web
                port:
                  number: 80
```

Produces: `undefined`

## Common mistakes

### Expecting controller annotations to translate

**Why it goes wrong.** Annotations like rewrite-target are nginx-specific extensions with no place in the Gateway API spec. Some map to a filter, some have no equivalent at all.

**Instead.** Check each annotation individually. The ones with no equivalent need a rethink, not a translation.

### Assuming a HTTPRoute attaches automatically

**Why it goes wrong.** A route must reference a Gateway through parentRefs, and the Gateway must allow the route's namespace. Both sides have to agree or the route is ignored silently.

**Instead.** Set parentRefs, and check allowedRoutes on the Gateway listener.

### Treating GatewayClass as optional

**Why it goes wrong.** A Gateway with no GatewayClass matching an installed controller is accepted and never programmed. There is no error, only a Gateway that never gets an address.

**Instead.** Confirm the GatewayClass exists and its controller is running before debugging routes.

## Others in Kubernetes

- [Kubernetes Ingress Generator](https://www.cloudopstoolkit.com/kubernetes-ingress-generator.md): Generate an Ingress with the required pathType on every path, an ingressClassName rather than the deprecated annotation, and TLS wired correctly.
- [Kubernetes Quantity Parser](https://www.cloudopstoolkit.com/kubernetes-quantity-parser.md): Convert and validate Kubernetes resource quantities: millicores to cores, Mi to MB, and every suffix the API server accepts.
- [Kubernetes API Deprecation Checker](https://www.cloudopstoolkit.com/kubernetes-api-deprecation-checker.md): Paste your manifests, pick a target version, and see which objects stop applying and which break later.
- [Kubernetes API Version Checker](https://www.cloudopstoolkit.com/kubernetes-api-version-checker.md): Check every apiVersion in a manifest against a target cluster version.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
