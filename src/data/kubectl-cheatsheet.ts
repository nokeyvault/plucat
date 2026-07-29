// kubectl, grouped by the question rather than by the verb.
//
// The official cheat sheet is organised by command and is excellent at
// answering "what are the flags for `kubectl get`". It is poor at answering
// "how do I find out why this pod will not start", which is the question people
// actually arrive with, so that is how this one is arranged.
//
// Deliberately not a complete flag reference: `kubectl <verb> --help` is
// authoritative, always current, and already on the machine.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export const KUBECTL_GROUPS: ReferenceGroup[] = [
  {
    title: "Why will this pod not start",
    blurb:
      "In order. Each one answers a different question and the first two settle most cases.",
    entries: [
      {
        code: "kubectl describe pod",
        meaning:
          "The Events at the bottom are the answer nine times out of ten. FailedScheduling means no node fits, ImagePullBackOff means the registry said no, and CrashLoopBackOff means it started and exited.",
        action: "Read the events from the bottom up. They are in time order and the oldest is usually the cause.",
        command: `kubectl describe pod my-pod | tail -20`,
      },
      {
        code: "kubectl logs --previous",
        name: "the flag that matters in a crash loop",
        meaning:
          "Without `--previous` you get the logs of the container that is running now, which in a crash loop is the one that has not failed yet. The output you want belongs to the instance that already died.",
        action: "Always use `--previous` when the pod is restarting. Without it you are reading the wrong container.",
        command: `kubectl logs my-pod --previous
kubectl logs my-pod -c sidecar --previous`,
      },
      {
        code: "kubectl get events --sort-by",
        meaning:
          "Events are not sorted by time by default, which makes the default output nearly useless during an incident.",
        action: "Always sort. Events also expire after an hour by default, so this is not a historical record.",
        command: `kubectl get events -A --sort-by=.lastTimestamp | tail -30`,
      },
      {
        code: "kubectl debug",
        name: "for a container with no shell",
        meaning:
          "An ephemeral container attaches to a running pod with your choice of image, so a distroless container with no shell can still be inspected. `--target` shares the process namespace with a named container.",
        action: "This is the answer to `exec: bash: not found`, which no amount of `kubectl exec` will get around.",
        command: `kubectl debug -it my-pod --image=busybox --target=app`,
      },
    ],
  },
  {
    title: "What is actually deployed",
    entries: [
      {
        code: "kubectl get -o yaml",
        name: "with the noise removed",
        meaning:
          "The raw output carries managedFields, which is usually longer than the object itself and never what anybody wants to read.",
        action: "Strip it. `--show-managed-fields=false` is the default since 1.21, but the annotation is separate.",
        command: `kubectl get deploy api -o yaml \\
  | yq 'del(.metadata.annotations."kubectl.kubernetes.io/last-applied-configuration")'`,
      },
      {
        code: "kubectl get -o custom-columns",
        meaning: "A table of exactly the fields you want, which beats piping JSON through jq for anything routine.",
        action: "The JSONPath tool on this site tests these expressions, including kubectl's own dialect differences.",
        command: `kubectl get pods -o custom-columns=\\
NAME:.metadata.name,\\
NODE:.spec.nodeName,\\
STATUS:.status.phase`,
      },
      {
        code: "kubectl api-resources",
        meaning:
          "What this cluster actually serves, with the short names and whether each kind is namespaced. The only authoritative answer for a cluster with CRDs.",
        action: "Use `--api-group` to narrow it, and `kubectl explain <kind> --recursive` for the fields.",
        command: `kubectl api-resources --namespaced=true --api-group=apps
kubectl explain deployment.spec.strategy --recursive`,
      },
      {
        code: "kubectl diff",
        meaning:
          "What an apply would change, computed by the server rather than by the client, so it accounts for defaulting and mutating webhooks.",
        action: "Run this before every apply that matters. It exits non-zero when there is a difference, which makes it usable in CI.",
        command: `kubectl diff -f manifest.yaml`,
      },
    ],
  },
  {
    title: "Rollouts, and undoing them",
    entries: [
      {
        code: "kubectl rollout status --timeout",
        meaning:
          "Blocks until the rollout finishes or the timeout expires, and exits non-zero on timeout. Without a timeout it blocks forever, which in a pipeline means a hung job rather than a failed one.",
        action: "Always set a timeout in automation.",
        command: `kubectl rollout status deploy/api --timeout=5m`,
      },
      {
        code: "kubectl rollout undo",
        meaning:
          "Rolls back to the previous ReplicaSet. `revisionHistoryLimit` decides how many are kept and defaults to 10, so there is a limit to how far back this goes.",
        action: "`--to-revision` picks a specific one. `kubectl rollout history` lists them.",
        command: `kubectl rollout history deploy/api
kubectl rollout undo deploy/api --to-revision=3`,
      },
      {
        code: "kubectl rollout restart",
        meaning:
          "Rolls every pod without changing the spec, by setting a restart annotation on the template. This is the correct way to pick up a changed ConfigMap or Secret, because those do not trigger a rollout on their own.",
        action:
          "Prefer this to deleting pods. Deleting them bypasses the rolling update strategy and can take the whole deployment down at once.",
        command: `kubectl rollout restart deploy/api`,
      },
    ],
  },
  {
    title: "Permissions",
    entries: [
      {
        code: "kubectl auth can-i --as",
        meaning:
          "Answers the RBAC question directly instead of reading role bindings. `--as` impersonates, which needs impersonation rights but turns a long investigation into one command.",
        action: "`--list` shows everything a subject can do, which is the fastest way to audit a ServiceAccount.",
        command: `kubectl auth can-i get secrets \\
  --as=system:serviceaccount:prod:api -n prod

kubectl auth can-i --list \\
  --as=system:serviceaccount:prod:api -n prod`,
      },
      {
        code: "kubectl auth whoami",
        meaning: "Who the current kubeconfig authenticates as, which is not always what the context name suggests.",
        action: "First thing to check when a permission error makes no sense. Available since 1.26.",
        command: `kubectl auth whoami`,
      },
    ],
  },
  {
    title: "Getting data in and out",
    entries: [
      {
        code: "kubectl port-forward",
        meaning:
          "Forwards a local port to a pod or a service. To a Service it picks one backing pod rather than load balancing, which is why a forward to a three-replica Service shows one replica's behaviour.",
        action: "Forward to a specific pod when the replica matters. It also dies silently when the pod is replaced.",
        command: `kubectl port-forward svc/api 8080:80
kubectl port-forward pod/api-abc123 8080:8080`,
      },
      {
        code: "kubectl cp",
        meaning:
          "Copies files in and out, and it needs `tar` in the container. A distroless image has none, so this fails with an unhelpful error.",
        action: "For an image without tar, `kubectl exec ... cat` out and a shell redirect in is the fallback.",
        command: `kubectl cp my-pod:/var/log/app.log ./app.log
kubectl exec my-pod -- cat /var/log/app.log > app.log`,
      },
      {
        code: "kubectl apply --dry-run=server",
        meaning:
          "Validates against the real API server, including admission webhooks and CRD schemas, without persisting. `--dry-run=client` only checks that the YAML parses, which is far weaker and is what people usually run by accident.",
        action:
          "Use `server` always. It is the only validation that knows your cluster's version, its CRDs and its webhooks.",
        command: `kubectl apply --dry-run=server -f manifest.yaml`,
      },
    ],
  },
  {
    title: "Two flags that prevent accidents",
    entries: [
      {
        code: "--context and --namespace, every time",
        meaning:
          "The single most expensive kubectl mistake is running a correct command against the wrong cluster. A context set twenty minutes ago is not a safety mechanism.",
        action:
          "Put the context and namespace in your prompt with kube-ps1 or starship, and pass `--context` explicitly in anything scripted.",
        command: `kubectl config current-context
kubectl --context=staging -n prod get pods`,
      },
      {
        code: "--force --grace-period=0",
        name: "what it actually does",
        meaning:
          "Deletes the object from the API server without waiting for the kubelet to confirm the container stopped. For a StatefulSet pod this can leave the process running and the volume attached while a replacement starts, which is two writers on one disk.",
        action:
          "Never use this on a StatefulSet pod as a first resort. If a pod is stuck terminating, find out why: it is nearly always a finalizer or a volume that will not detach.",
        command: `kubectl get pod my-pod -o jsonpath='{.metadata.finalizers}'`,
      },
    ],
  },
];
