// Pod status, for the reference page.
//
// The framing that makes this page worth existing: **the STATUS column in
// kubectl get pod is not pod.status.phase**. Kubernetes defines exactly five
// phases (Pending, Running, Succeeded, Failed, Unknown) and kubectl almost
// never prints one of them. Everything else people search for is a string
// kubectl synthesises from container statuses, the pod's deletion timestamp
// and status.reason. There is no CrashLoopBackOff phase, no Terminating
// phase and no Evicted phase, which is why filtering on
// `--field-selector status.phase=CrashLoopBackOff` returns nothing and looks
// like a kubectl bug.
//
// The groups follow the order a pod moves through (waiting to start, running,
// ending) rather than alphabetically, because the useful question is always
// "how far did it get before it stopped".
//
// The conditions group is last but is usually where the answer is: an
// Unschedulable PodScheduled condition carries the per-node rejection counts,
// which is a real diagnosis, and the STATUS column carries the word "Pending",
// which is not.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export const POD_STATUS_GROUPS: ReferenceGroup[] = [
  {
    title: "The five phases, which is all Kubernetes defines",
    blurb:
      "pod.status.phase has exactly five possible values and they are the only ones the API knows about. If you are looking at a status that is not in this list, you are looking at something kubectl assembled for display.",
    entries: [
      {
        code: "Pending",
        name: "Accepted by the API server, not yet running",
        meaning:
          "The pod object exists and at least one container has not started. That covers two completely different situations: the scheduler has not placed it on a node, or it is on a node and the kubelet is still pulling images or mounting volumes. Only the first is a scheduling problem, and the STATUS column does not tell you which one you have.",
        action:
          "Look at whether spec.nodeName is set. Empty means the scheduler has not chosen a node, and the reason is on the PodScheduled condition. Set means the kubelet has it and the delay is images or volumes.",
        command: `kubectl get pod <pod> -o jsonpath='{.spec.nodeName}{"\\n"}'

# empty  -> not scheduled, read the PodScheduled condition
# a name -> the kubelet has it, read the events`,
      },
      {
        code: "Running",
        name: "Bound to a node, at least one container started",
        meaning:
          "The pod is on a node and its containers have been created. At least one is running, or starting, or restarting. Running says nothing about whether the application works, whether it serves traffic, or whether it is in a crash loop between restarts. A pod can be Running and 0/1 READY for as long as you leave it there.",
        action:
          "Read the READY column, not the phase. Running with 0 ready containers is a readiness probe result, not a startup delay.",
      },
      {
        code: "Succeeded",
        name: "Every container exited 0 and will not be restarted",
        meaning:
          "All containers terminated successfully and nothing will restart them. kubectl prints this as Completed, not as Succeeded, which is why searching for the word you saw finds nothing about phases. Only pods with restartPolicy OnFailure or Never can reach it, so a Deployment pod never does.",
        command: `kubectl get pod <pod> -o jsonpath='{.status.phase}{"\\n"}'
# Succeeded, while kubectl get pod prints: Completed`,
      },
      {
        code: "Failed",
        name: "Every container terminated and at least one failed",
        meaning:
          "All containers stopped and one exited non-zero or was killed by the system. Evicted, NodeAffinity and UnexpectedAdmissionError are all phase Failed with a status.reason set, and kubectl prints the reason instead of the phase. Failed pod objects are kept until garbage collection, so they pile up in kubectl get pods long after the incident.",
        action:
          "Read status.reason, which is the word kubectl is showing you, and status.message, which is the sentence explaining it.",
        command: `kubectl get pod <pod> \\
  -o jsonpath='{.status.reason}: {.status.message}{"\\n"}'`,
      },
      {
        code: "Unknown",
        name: "The node stopped reporting",
        meaning:
          "The control plane cannot reach the kubelet, so the pod's real state is unavailable. The important part is what this does not mean: the pod may well still be running, with its process alive and its volume mounted, on a node that has simply lost its network. Kubernetes cannot tell a dead node from an unreachable one, and it does not guess.",
        action:
          "Check the node before the pod. A node that is NotReady gets the unreachable taint, and pods on it are marked for deletion after the toleration period, usually five minutes. A StatefulSet will not create the replacement until the old pod object is actually gone, which is deliberate: two pods with the same identity writing the same volume is worse than downtime.",
        command: `kubectl get node
kubectl describe node <node> | sed -n '/Conditions:/,/Addresses:/p'`,
      },
    ],
  },
  {
    title: "Waiting to start",
    blurb:
      "Everything here is a container waiting reason lifted straight into the STATUS column. Nothing has run yet, so kubectl logs is empty and the events are the whole story.",
    entries: [
      {
        code: "ContainerCreating",
        name: "The kubelet has the pod and is setting it up",
        meaning:
          "Sandbox creation, volume mounting and image pulling all happen under this one word. For a few seconds it is normal. Stuck here for minutes it is one of four things: a ConfigMap or Secret mounted as a volume that does not exist (a missing volume blocks the mount, while a missing key in an env var gives CreateContainerConfigError instead), a PVC that will not attach or mount, IP exhaustion on the CNI so no sandbox can be created, or a genuinely large image still being pulled.",
        action:
          "Read the events. FailedMount names the volume, FailedAttachVolume names the PVC, FailedCreatePodSandBox is usually the CNI and the message often says the IP pool is full.",
        command: `kubectl describe pod <pod> | sed -n '/Events:/,$p'

# FailedMount            -> missing ConfigMap/Secret, or a volume that will not mount
# FailedAttachVolume     -> the PVC is bound elsewhere or the node cannot attach it
# FailedCreatePodSandBox -> CNI: often no free IPs on the node`,
      },
      {
        code: "PodInitializing",
        name: "Init containers are done, app containers have not started",
        meaning:
          "Every init container completed and the kubelet has not yet reported an application container as started. This is a normal transient state. Left there, it means the same things as ContainerCreating, because it is the same work happening for the application containers.",
      },
      {
        code: "Init:0/2",
        name: "Init containers are running, none finished",
        meaning:
          "The numbers are completed init containers out of the total. Init containers run to completion, one at a time, in order, and nothing after the failing one ever starts. The trap is logs: kubectl logs without -c targets the first application container, which has never run, so it returns an error about waiting to start rather than the output you need.",
        action:
          "Name the init container. Init:1/3 means the second one in the list is the one running now.",
        command: `kubectl get pod <pod> -o jsonpath='{.spec.initContainers[*].name}{"\\n"}'
kubectl logs <pod> -c <init-container-name>`,
      },
      {
        code: "Init:CrashLoopBackOff",
        name: "An init container keeps failing",
        meaning:
          "The init container exits non-zero, gets restarted, and is now being backed off. Everything after it is blocked indefinitely. This is very often a wait-for-dependency init container whose dependency is not coming, so the pod sits here forever while the actual problem is in a different namespace.",
        action:
          "Read the previous logs of the init container by name. Init:Error is the same failure before the back-off started.",
        command: "kubectl logs <pod> -c <init-container-name> --previous",
      },
      {
        code: "ErrImagePull",
        name: "The pull just failed",
        meaning:
          "The first failure. The kubelet asked the runtime for the image and got an error back: no such tag, no such repository, unauthorized, or the registry did not answer. The message on the event is the registry's own and is usually specific.",
        action:
          "Check the reference character by character, then check credentials. InvalidImageName is a different status and means the string is not a parseable reference at all, which is usually a template that did not render.",
        command: `kubectl describe pod <pod> | grep -A3 -i "failed to pull"`,
      },
      {
        code: "ImagePullBackOff",
        name: "The retry state after ErrImagePull",
        meaning:
          "Not a separate fault. The pull failed, the kubelet is waiting before trying again, and the delay grows to a cap of five minutes. So ErrImagePull is what you catch if you look immediately and ImagePullBackOff is what you find later, for the identical problem.",
        action:
          "On a private registry this is nearly always the imagePullSecret: missing, wrong, or in another namespace. A pull secret is namespaced and does not apply across namespaces.",
        command: `kubectl get pod <pod> -o jsonpath='{.spec.imagePullSecrets[*].name}{"\\n"}'
kubectl get secret <secret> -n <namespace>`,
      },
      {
        code: "CreateContainerConfigError",
        name: "A referenced object or key does not exist",
        meaning:
          "The kubelet cannot build the container's configuration. Almost always a configMapKeyRef or secretKeyRef pointing at an object that is missing, or at a key that is missing inside an object that exists. It is also what runAsNonRoot produces when the image's user is a name rather than a numeric uid, because the kubelet cannot prove the user is not root.",
        action:
          "The event names the object and the key directly. Check the namespace as well as the name.",
        command: "kubectl describe pod <pod> | grep -i \"couldn't find\\|not found\"",
      },
      {
        code: "CreateContainerError",
        name: "The runtime refused to create the container",
        meaning:
          "Configuration was fine and the runtime would not create the container. Common causes are a hostPath whose type does not match what is on the node, a mount path that collides with a file, a duplicate container name left behind by an unclean restart, and a requested device that is not present.",
        action: "The runtime's own error is in the event message and names the path or device.",
        command: "kubectl describe pod <pod> | sed -n '/Events:/,$p'",
      },
      {
        code: "RunContainerError",
        name: "The container was created and would not start",
        meaning:
          "One step further than CreateContainerError. The container exists and the runtime could not run it: a command that is not executable, a seccomp or AppArmor profile that is not installed on the node, a config file mounted over a directory the process needs, or a permission problem on the entrypoint.",
        action:
          "Check the entrypoint exists and is executable in the image before looking anywhere else. Exit codes 126 and 127 describe the same class of failure from the other side.",
      },
    ],
  },
  {
    title: "Running, and what running does not mean",
    blurb:
      "The pod is on a node with containers started. These statuses are about what happened next, and the READY column matters more than any of them.",
    entries: [
      {
        code: "Running 0/1",
        name: "Running is not Ready",
        meaning:
          "The container is up and the readiness probe is failing, so the pod is removed from every Service endpoint and receives no traffic. It can stay like this for hours without restarting, because readiness never kills anything: that is liveness. The READY column counts ready containers within the pod, not pods, so 1/2 on a sidecar deployment means one of two containers in that one pod is ready.",
        action:
          "Read the probe result on the events, then check the probe actually matches the application: the right port, the right path, and a scheme that is https when the container serves TLS.",
        command: `kubectl describe pod <pod> | grep -i "readiness\\|unhealthy"
kubectl get pod <pod> -o jsonpath='{.status.conditions[?(@.type=="Ready")].message}{"\\n"}'`,
      },
      {
        code: "CrashLoopBackOff",
        name: "Restarts are being delayed, and that is all it says",
        meaning:
          "The container exits, the kubelet restarts it, it exits again, and the kubelet now waits before the next attempt. It carries no diagnostic information at all. The phase underneath is still Running. The back-off doubles from ten seconds to a five-minute ceiling and only resets after the container has run for ten continuous minutes, which is why a fix appears to do nothing for five minutes.",
        action:
          "Read the previous container's logs and the exit code. After deploying a fix, delete the pod rather than waiting out the back-off.",
        command: `kubectl logs <pod> --previous --tail=50
kubectl get pod <pod> \\
  -o jsonpath='{.status.containerStatuses[0].lastState.terminated}'`,
      },
      {
        code: "OOMKilled",
        name: "The container was killed for exceeding its memory limit",
        meaning:
          "Shown in the STATUS column when the last termination reason was an out-of-memory kill and the container is not currently waiting on something else. It comes with exit code 137, which is SIGKILL, and 137 on its own has a second unrelated cause, so the word OOMKilled is the part that is actually evidence.",
        action:
          "Raise limits.memory or reduce what the process holds. The limit counts the page cache the process causes and any memory-backed emptyDir, including /dev/shm, so a container can be killed without leaking anything.",
        command: `kubectl get pod <pod> \\
  -o jsonpath='{.status.containerStatuses[*].lastState.terminated.reason}{"\\n"}'`,
      },
      {
        code: "Error",
        name: "Terminated with a non-zero exit code",
        meaning:
          "The container stopped and did not succeed, and nothing is restarting it. On a Job this is a failed attempt. It is the plainest status on this page and it means the answer is entirely in the application's logs and its exit code.",
        command: `kubectl logs <pod> --tail=50
kubectl get pod <pod> \\
  -o jsonpath='{.status.containerStatuses[0].state.terminated.exitCode}{"\\n"}'`,
      },
      {
        code: "Completed",
        name: "Exited 0, and whether that is good depends on the owner",
        meaning:
          "Every container exited 0. For a Job pod that is the end: restartPolicy is OnFailure or Never, the phase is Succeeded, and the pod stays as a Completed record. For a Deployment pod it is a restart, because a Deployment's template must use restartPolicy: Always, so a container that finishes is started again immediately and the pod eventually reports CrashLoopBackOff without anything having failed.",
        action:
          "If the workload is meant to finish, it is a Job, not a Deployment. If it is meant to stay up, the entrypoint is returning when it should block, which is usually a process daemonising itself.",
        command: `kubectl get pod <pod> -o jsonpath='{.metadata.ownerReferences[*].kind}{"\\n"}'`,
      },
    ],
  },
  {
    title: "Ending, and failing to end",
    blurb:
      "Statuses about a pod being removed, or about a pod the cluster has given up on. Several of these leave objects behind that outlive the incident.",
    entries: [
      {
        code: "Terminating",
        name: "A deletion timestamp is set",
        meaning:
          "Not a phase and not a container state. kubectl prints Terminating whenever metadata.deletionTimestamp is set, and that check wins over everything else, which is why a crash-looping pod being deleted stops showing CrashLoopBackOff. Normal termination is SIGTERM, then the grace period, then SIGKILL, so a pod stuck longer than terminationGracePeriodSeconds is not slow to shut down: it is blocked.",
        action:
          "A pod that will not finish terminating has a finalizer. Read metadata.finalizers, then find the controller that owns that finalizer and work out why it is not completing. Deleting the finalizer by hand is skipping the cleanup it exists to perform.",
        command: `kubectl get pod <pod> -o jsonpath='{.metadata.finalizers}{"\\n"}'
kubectl get pod <pod> -o jsonpath='{.metadata.deletionTimestamp}{"\\n"}'`,
      },
      {
        code: "--force --grace-period=0",
        name: "What force deletion actually does",
        meaning:
          "It removes the pod object from the API server without waiting for the kubelet to confirm that anything stopped. If the node is unreachable, which is the usual reason people reach for it, the container is very likely still running with its volume still mounted. Kubernetes then believes the pod is gone and the controller creates a replacement. For a StatefulSet with a ReadWriteOnce volume that gives you two instances with the same identity writing the same disk, which is how force deletion corrupts a database.",
        action:
          "Fix the node or delete the Node object instead: removing the node lets the control plane clean up its pods safely. Force delete only when you know the container is not running.",
        command: `# safe: the node is genuinely gone
kubectl delete node <node>

# dangerous on a StatefulSet with an RWO volume
kubectl delete pod <pod> --force --grace-period=0`,
      },
      {
        code: "Evicted",
        name: "The kubelet removed the pod to reclaim a resource",
        meaning:
          "The node ran short of memory, disk or inodes and the kubelet evicted pods to recover. Order is decided by QoS class: BestEffort first, then Burstable pods over their requests, then Guaranteed. A pod with no resource requests is the first thing killed on a busy node whatever it is doing. Phase is Failed with status.reason Evicted, and the object is kept until garbage collection, so kubectl get pods can show dozens of them from one bad night.",
        action:
          "Set requests so the workload is not BestEffort, then find what filled the node. Ephemeral storage from logs and emptyDirs is a more common cause than memory.",
        command: `kubectl get pods -A --field-selector status.phase=Failed
kubectl get pods -A --field-selector status.phase=Failed \\
  -o name | xargs -r kubectl delete`,
      },
      {
        code: "ContainerStatusUnknown",
        name: "The kubelet lost track of the container",
        meaning:
          "The kubelet cannot report what happened to a container it was running, usually because the node or the kubelet restarted mid-flight. The container's real fate is not recorded anywhere, so there is no exit code to read and no previous logs to fetch.",
        action:
          "Look at the node rather than the pod: the kubelet's own restart time, and whether the node rebooted.",
        command: "kubectl get events -A --field-selector reason=NodeNotReady",
      },
      {
        code: "NodeAffinity",
        name: "The pod is bound to a node it no longer fits",
        meaning:
          "The scheduler placed the pod on a node, and by the time the kubelet admitted it the node no longer satisfied the pod's nodeAffinity or nodeSelector. The usual cause is a label being changed or removed on a running node. Phase is Failed with status.reason NodeAffinity, and the pod is dead: it is not rescheduled, because it is already bound.",
        action:
          "Delete the pod so its controller creates a new one, then work out which label changed. A pod with no controller has to be recreated by hand.",
        command: `kubectl get node <node> --show-labels
kubectl get pod <pod> -o jsonpath='{.spec.affinity}{"\\n"}'`,
      },
      {
        code: "UnexpectedAdmissionError",
        name: "The kubelet rejected a pod it had already been given",
        meaning:
          "Admission on the node failed for a reason that is not one of the named ones. In practice it means something about the node's resources changed between the scheduler's decision and the kubelet's admission: a device plugin reallocating GPUs, a kubelet restart that changed reserved capacity, or topology manager being unable to satisfy the requested alignment. Phase is Failed, and like Evicted these accumulate as objects.",
        action:
          "Read status.message, which names the specific admission failure. Then check whether the node is running a device plugin or has topology or CPU manager policies configured.",
        command: `kubectl get pod <pod> -o jsonpath='{.status.message}{"\\n"}'`,
      },
    ],
  },
  {
    title: "Conditions, which is where the reason usually is",
    blurb:
      "status.conditions carries a reason and a message per condition, and that is a diagnosis rather than a word. Almost every question the STATUS column raises is answered here or in the events.",
    entries: [
      {
        code: "PodScheduled",
        name: "Whether a node has been chosen",
        meaning:
          "False with reason Unschedulable is the single most useful thing on a Pending pod, because the message enumerates why every node was rejected, with counts. That is the actual answer: insufficient cpu on three nodes, a taint on two, an unmatched selector on the rest. Note that a pod with no events at all is normal here, because a pod nobody has evaluated yet also has nothing to report, and after about an hour the events are garbage collected anyway.",
        action:
          "Read the message, not the condition. It is the same text kubectl describe shows under Events as FailedScheduling.",
        command: `kubectl get pod <pod> \\
  -o jsonpath='{.status.conditions[?(@.type=="PodScheduled")].message}{"\\n"}'

0/6 nodes are available: 3 Insufficient cpu,
2 node(s) had untolerated taint {dedicated: gpu},
1 node(s) didn't match Pod's node affinity/selector.`,
      },
      {
        code: "Initialized",
        name: "Whether every init container completed",
        meaning:
          "True once all init containers have exited 0. It stays False for the entire time a pod shows Init:0/2 or Init:CrashLoopBackOff, and while it is False no application container has been created, so there is nothing to get logs from.",
        command: `kubectl get pod <pod> \\
  -o jsonpath='{range .status.conditions[*]}{.type}={.status} {.reason}{"\\n"}{end}'`,
      },
      {
        code: "ContainersReady",
        name: "Whether every container passes its readiness probe",
        meaning:
          "True when all containers in the pod are ready. This is the raw container answer, before readinessGates are taken into account.",
      },
      {
        code: "Ready",
        name: "Whether the pod is put into Service endpoints",
        meaning:
          "ContainersReady combined with any readinessGates on the pod spec. It is what decides Service membership, so a pod can have every container ready and still not be Ready if a readiness gate is unsatisfied. That case is common with cloud load balancer controllers, which use a gate to hold the pod out until the target group registration has actually completed.",
        action:
          "If ContainersReady is True and Ready is False, look at spec.readinessGates and at whichever controller is meant to set that condition.",
        command: `kubectl get pod <pod> -o jsonpath='{.spec.readinessGates}{"\\n"}'`,
      },
      {
        code: "DisruptionTarget",
        name: "The pod is about to be terminated by something",
        meaning:
          "Set with a reason naming what is removing the pod: PreemptionByScheduler when a higher PriorityClass took its space, EvictionByEvictionAPI for a drain or any eviction API call, DeletionByTaintManager for a NoExecute taint, TerminationByKubelet for node pressure or a graceful node shutdown. This is how you tell a pod that crashed from a pod that something else deliberately removed.",
        action:
          "Check it before blaming the application. A pod that vanished during a node drain and a pod that crashed look identical in a dashboard and are not the same incident.",
        command: `kubectl get pod <pod> \\
  -o jsonpath='{.status.conditions[?(@.type=="DisruptionTarget")].reason}{"\\n"}'`,
      },
      {
        code: "PodReadyToStartContainers",
        name: "Whether the sandbox exists and has a network",
        meaning:
          "Added under this name in 1.28 and on by default from 1.29, replacing the earlier PodHasNetwork. False means the pod sandbox has not been created or the CNI has not assigned an IP, which separates a slow network setup from a slow image pull. Both look like ContainerCreating in the STATUS column.",
        command: `kubectl get pod <pod> \\
  -o jsonpath='{.status.conditions[?(@.type=="PodReadyToStartContainers")].status}{"\\n"}'`,
      },
    ],
  },
];
