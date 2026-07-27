// CrashLoopBackOff, for the reference page.
//
// The framing that makes this page worth existing: **CrashLoopBackOff is not
// an error and carries no diagnostic information at all.** It is a state
// meaning "this container keeps exiting, so I am waiting longer before trying
// again". The actual cause is always somewhere else, and the page is
// organised around where to look rather than around a list of causes.
//
// The second thing almost nobody knows is that the back-off timer resets only
// after the container has run successfully for ten minutes, which is why a
// pod that nearly works stays stuck at five-minute retries for hours.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export const CRASHLOOP_GROUPS: ReferenceGroup[] = [
  {
    title: "What the status actually means",
    blurb:
      "CrashLoopBackOff is not a failure mode. It is the kubelet saying it has restarted this container several times and is now waiting before the next attempt.",
    entries: [
      {
        code: "CrashLoopBackOff",
        name: "The container keeps exiting, so restarts are being delayed",
        meaning:
          "The kubelet restarted the container, it exited again, and this has happened enough times that the kubelet is now backing off. The status says nothing about why. It is a timer, not a diagnosis, and every minute spent searching for the meaning of CrashLoopBackOff is a minute not spent reading the previous container's logs.",
        action:
          "Get the exit code and the previous logs. Those two answer it almost every time.",
        command: `kubectl logs <pod> --previous
kubectl get pod <pod> -o jsonpath='{.status.containerStatuses[0].lastState.terminated}'`,
      },
      {
        code: "The back-off schedule",
        name: "10s, 20s, 40s, 80s, 160s, then 5 minutes forever",
        meaning:
          "The delay doubles after each failure and is capped at five minutes. The part that surprises people is the reset condition: the timer only goes back to ten seconds after the container has run successfully for ten continuous minutes. A container that starts, works for eight minutes and then dies never resets, so it stays at the five-minute ceiling indefinitely, and a fix deployed to it appears to do nothing for five minutes.",
        action:
          "After deploying a fix, delete the pod rather than waiting. A new pod starts with a fresh back-off timer.",
        command: "kubectl delete pod <pod>   # the Deployment recreates it immediately",
      },
      {
        code: "RESTARTS",
        name: "Reading the restart count",
        meaning:
          "The number in kubectl get pod is the total for the pod's lifetime, and the time in brackets is how long since the last restart. A count that is high but static means the container has stabilised. A count climbing every few minutes is a live crash loop.",
        command: `kubectl get pod -w

NAME       READY   STATUS             RESTARTS        AGE
api-7d9f   0/1     CrashLoopBackOff   6 (2m11s ago)   14m`,
      },
    ],
  },
  {
    title: "The causes, roughly in order of how often they are it",
    blurb:
      "All of these produce the same CrashLoopBackOff status. The exit code and the events tell them apart.",
    entries: [
      {
        code: "Application error on startup",
        name: "Usually exit code 1",
        meaning:
          "The process started and decided it could not continue: a missing environment variable, an unreachable database, a config file that does not parse. This is the most common cause by a wide margin, and the reason is printed in the logs of the instance that died.",
        action: "Read the previous logs. The answer is almost always in the first ten lines.",
        command: "kubectl logs <pod> --previous --tail=50",
      },
      {
        code: "OOMKilled",
        name: "Exit code 137 with reason OOMKilled",
        meaning:
          "The container exceeded its memory limit during startup. A JVM is the classic case: older JVMs read the host's total memory rather than the cgroup limit and size a heap far larger than the container is permitted, so the process is killed before it finishes booting.",
        action:
          "Raise limits.memory, or set the heap explicitly against the limit. Note that a memory-backed emptyDir, including /dev/shm, counts towards the limit.",
        command: `kubectl get pod <pod> -o jsonpath='{.status.containerStatuses[0].lastState.terminated.reason}'`,
      },
      {
        code: "Exit code 0",
        name: "It succeeded, and that is the problem",
        meaning:
          "A Deployment's pod template must use restartPolicy: Always, so a container that completes successfully is started again immediately. Do that a few times and the pod reports CrashLoopBackOff without anything ever having failed. The usual cause is a process that daemonises itself, or a workload that is genuinely a batch job.",
        action:
          "If it is meant to finish, make it a Job. If it is meant to stay up, stop the process forking into the background.",
      },
      {
        code: "Liveness probe failing",
        name: "The container is killed, not crashing",
        meaning:
          "The application is fine and the liveness probe says otherwise, so the kubelet restarts it, repeatedly. The tell is in the events rather than the logs: the logs look like a clean startup followed by a clean shutdown, over and over. A liveness probe with too short an initialDelaySeconds on a slow-starting application produces exactly this, and it can never recover on its own.",
        action:
          "Add a startupProbe so liveness does not begin until the application is up. Increase initialDelaySeconds only as a stopgap: it delays every later check too.",
        command: `kubectl describe pod <pod> | grep -i "liveness\\|unhealthy"`,
      },
      {
        code: "Missing ConfigMap or Secret",
        name: "Often CreateContainerConfigError, not CrashLoopBackOff",
        meaning:
          "A referenced ConfigMap or Secret does not exist, or the key inside it does not. If it is mounted or referenced with configMapKeyRef the pod never starts and the status is CreateContainerConfigError. With envFrom and a key that is not a valid shell identifier, the key is skipped silently and the application starts without it, which then fails as an ordinary application error.",
        action: "Check the events, then check the referenced object exists in the same namespace.",
        command: "kubectl describe pod <pod> | sed -n '/Events:/,$p'",
      },
      {
        code: "Read-only root filesystem",
        name: "The container dies on its first temp file",
        meaning:
          "readOnlyRootFilesystem: true without a writable /tmp kills most images the moment they try to write anything, which for many runtimes is during startup. The error is a permission denied on a path nobody thought about.",
        action: "Mount an emptyDir at /tmp, and at any other path the process writes to.",
      },
      {
        code: "Wrong command or entrypoint",
        name: "Exit code 127 or 126",
        meaning:
          "The command does not exist in the image, or cannot be executed. 127 is not found, 126 is found but not runnable. A shell script with Windows line endings produces 127 and is invisible in every diff, because the interpreter line reads as /bin/sh followed by a carriage return.",
        action:
          "Check the binary exists and the script has Unix line endings. Also remember that in Kubernetes, command replaces the image's ENTRYPOINT and args replaces its CMD.",
      },
    ],
  },
  {
    title: "States people confuse with it",
    blurb:
      "These look similar in kubectl get pod and mean something entirely different. None of them are a crashing container.",
    entries: [
      {
        code: "ImagePullBackOff",
        name: "The image could not be pulled",
        meaning:
          "Nothing has run at all. The image name is wrong, the tag does not exist, or the registry needs credentials the node does not have. On a private registry this is nearly always a missing or wrong imagePullSecret, and the message is the same as for a genuinely missing image.",
        action:
          "Check the image reference, then check the pull secret exists in this namespace. A secret in another namespace does not apply.",
        command: "kubectl describe pod <pod> | grep -A3 Failed",
      },
      {
        code: "CreateContainerConfigError",
        name: "A referenced object is missing",
        meaning:
          "The container could not be configured, usually because a ConfigMap, Secret or key it references does not exist. It is also what runAsNonRoot produces when the image's user cannot be resolved to a numeric uid.",
        action: "The events name the missing object directly.",
      },
      {
        code: "Init:CrashLoopBackOff",
        name: "An init container is the one crashing",
        meaning:
          "Init containers run to completion, in order, before any application container starts. One that fails blocks everything after it forever, and kubectl logs without -c shows the application container, which has never run and has no output.",
        action: "Name the init container explicitly when reading logs.",
        command: `kubectl logs <pod> -c <init-container-name> --previous`,
      },
      {
        code: "Pending",
        name: "Nothing has been scheduled",
        meaning:
          "The pod has not been placed on a node, so no container has started. Insufficient CPU or memory, a nodeSelector matching nothing, an unsatisfiable topology constraint, or a PVC that cannot bind. The reason is in the events, and it is specific.",
        command: "kubectl describe pod <pod> | grep -A10 Events",
      },
    ],
  },
  {
    title: "The order to work through it",
    entries: [
      {
        code: "1. Previous logs",
        name: "Not the current ones",
        meaning:
          "The running container has usually printed nothing yet. Everything that explains the crash belongs to the instance that already exited.",
        command: "kubectl logs <pod> --previous --tail=50",
      },
      {
        code: "2. The exit code and reason",
        name: "Which narrows it to a category immediately",
        meaning:
          "137 with OOMKilled is memory. 137 with Error is an ignored SIGTERM. 1 is the application. 127 or 126 means it never ran. 0 means it succeeded and should not have been a Deployment.",
        command: `kubectl get pod <pod> \\
  -o jsonpath='{.status.containerStatuses[0].lastState.terminated}'`,
      },
      {
        code: "3. Events",
        name: "For everything that happened outside the container",
        meaning:
          "Probe failures, image pulls, scheduling, evictions and missing references are all here and none of them appear in the logs. Events are garbage collected after about an hour, so a pod that has been failing all night may have none left.",
        command: "kubectl describe pod <pod> | sed -n '/Events:/,$p'",
      },
      {
        code: "4. Run it by hand",
        name: "When the logs say nothing",
        meaning:
          "Start the same image with a shell instead of its entrypoint and look at the filesystem, the environment and the config it was given. This is the fastest way to find a missing file or a permission problem.",
        command: `kubectl run debug --rm -it --restart=Never \\
  --image=<same-image> --command -- sh

# or attach a debug container to the real pod:
kubectl debug -it <pod> --image=busybox --target=<container>`,
      },
    ],
  },
];
