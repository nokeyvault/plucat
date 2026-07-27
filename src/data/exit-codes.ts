// Container exit codes, for the reference page.
//
// The single most important thing on this page is that **137 is not a synonym
// for OOMKilled**. 137 is 128+9, which is SIGKILL, and SIGKILL is sent by the
// OOM killer *and* by the kubelet when a container ignores SIGTERM until the
// grace period runs out. Those are completely different bugs with completely
// different fixes, and almost every result for "kubernetes 137" says only the
// first. The distinguishing evidence is `lastState.terminated.reason`, so
// that is on the page.
//
// Kept as data rather than prose so the page can be filtered, and so a code
// can be linked to directly.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export const EXIT_CODE_GROUPS: ReferenceGroup[] = [
  {
    title: "The ones you actually see",
    blurb:
      "In practice almost every container that stops on its own stops with one of these. The signal codes are the interesting half: anything at or above 128 means the process did not choose to exit.",
    entries: [
      {
        code: "137",
        name: "SIGKILL, which is 128 + 9",
        meaning:
          "The process was killed outright and could not do anything about it, because SIGKILL cannot be caught or ignored. There are two very different causes and this code does not tell them apart: either the container hit its memory limit and the kernel OOM killer took it, or it ignored SIGTERM for the whole termination grace period and the kubelet escalated. Treating every 137 as a memory problem is why people raise limits on a container whose real bug is that it never handles SIGTERM.",
        action:
          "Read lastState.terminated.reason. If it says OOMKilled, the memory limit was hit: raise the limit or fix the leak, and remember the limit counts a memory-backed emptyDir and the page cache. If it says Error, the container was still running when the grace period expired, so handle SIGTERM and shut down cleanly.",
        command: `kubectl get pod <pod> -o jsonpath='{.status.containerStatuses[0].lastState.terminated}' | jq

# reason: OOMKilled  -> memory limit
# reason: Error      -> ignored SIGTERM, kubelet escalated`,
      },
      {
        code: "143",
        name: "SIGTERM, which is 128 + 15",
        meaning:
          "The process was asked to stop and did. This is what a normal rolling update, a scale-down and a node drain all look like from inside the container, so on its own it is not a fault at all. It becomes interesting only when it is unexpected: a container exiting 143 with no deployment in flight means something evicted or preempted it.",
        action:
          "If it coincides with a rollout or a drain, nothing is wrong. If it does not, look for an eviction, a preemption by a higher PriorityClass, or a liveness probe failure that restarted the container.",
        command: `kubectl get events --field-selector involvedObject.name=<pod> \\
  --sort-by=.lastTimestamp`,
      },
      {
        code: "1",
        name: "General application error",
        meaning:
          "The process chose to exit and reported failure. This is the application's own exit code, so Kubernetes has nothing to add: everything useful is in the logs. An image whose entrypoint is a shell script very often collapses several different failures into this one code.",
        action:
          "Read the logs from the previous instance, not the current one. On a crash-looping pod the current container has usually not written anything yet.",
        command: "kubectl logs <pod> --previous",
      },
      {
        code: "0",
        name: "Success",
        meaning:
          "The process finished and reported success. For a Job that is the goal. For a Deployment it is still a restart, because a Deployment's pod template must use restartPolicy: Always, so a container that exits 0 is started again immediately and the pod eventually reports CrashLoopBackOff despite nothing having failed.",
        action:
          "If this is a workload that is meant to run to completion, it is a Job, not a Deployment. If it is meant to stay up, the entrypoint is returning when it should be blocking, which is usually a process daemonising itself.",
      },
    ],
  },
  {
    title: "Signals, and the arithmetic behind them",
    blurb:
      "Any code of 128 or above is 128 plus the signal number. That is a shell convention that containers inherit, and knowing it turns an opaque number back into a cause.",
    entries: [
      {
        code: "128 + n",
        name: "The general rule",
        meaning:
          "Subtract 128 and you have the signal number. 137 minus 128 is 9, which is SIGKILL. 143 minus 128 is 15, which is SIGTERM. This is why container exit codes cluster in the 130s and 140s and why a code in that range is never the application's own.",
        action: "Subtract 128, then look up the signal.",
        command: `kill -l | tr ' ' '\\n' | head -20

 1 SIGHUP     2 SIGINT     3 SIGQUIT    4 SIGILL
 6 SIGABRT    8 SIGFPE     9 SIGKILL   11 SIGSEGV
15 SIGTERM`,
      },
      {
        code: "139",
        name: "SIGSEGV, which is 128 + 11",
        meaning:
          "A segmentation fault: the process touched memory it does not own. In a container this is nearly always a genuine bug in native code, but it is also what you get from a binary built for the wrong architecture or against a different libc, which is common when an image built on an Apple Silicon laptop runs on an amd64 node.",
        action:
          "Check the image architecture matches the node before debugging the code. A cross-architecture image often fails this way rather than with a clear message.",
        command: `docker image inspect <image> --format '{{.Architecture}}/{{.Os}}'
kubectl get node <node> -o jsonpath='{.status.nodeInfo.architecture}'`,
      },
      {
        code: "134",
        name: "SIGABRT, which is 128 + 6",
        meaning:
          "The process aborted itself. Usually an unhandled C++ exception, an assertion failure, or a runtime deciding it cannot continue. The JVM exits this way on some fatal errors, and glibc raises it on heap corruption.",
        action: "The cause is in the application logs or a core dump, not in Kubernetes.",
      },
      {
        code: "130",
        name: "SIGINT, which is 128 + 2",
        meaning:
          "An interrupt, which is what Ctrl-C sends. Rare in a cluster because nothing sends SIGINT to a pod, so seeing it usually means something inside the container is signalling itself, or a process supervisor inside the image is passing it on.",
      },
    ],
  },
  {
    title: "The container never started",
    blurb:
      "These come from the runtime rather than from your process, and they mean the command was never executed. The logs are empty because nothing ran.",
    entries: [
      {
        code: "127",
        name: "Command not found",
        meaning:
          "The entrypoint or command does not exist inside the image. The usual causes are a typo, a binary that is not on PATH, or a shell script with CRLF line endings, where the interpreter line reads as /bin/sh\\r and no such file exists. That last one is invisible in every editor and every diff.",
        action:
          "Check the file exists in the image and has Unix line endings. A distroless or scratch base image also has no shell at all, so any shell-form CMD fails this way.",
        command: `docker run --rm --entrypoint ls <image> -l /path/to/binary
file entrypoint.sh    # look for "CRLF line terminators"`,
      },
      {
        code: "126",
        name: "Cannot execute",
        meaning:
          "The file is there and cannot be run. Either it is not marked executable, or it is not a binary the kernel can execute: a script with no shebang, or a binary for the wrong architecture. It is also what a read-only filesystem or a noexec mount produces.",
        action:
          "chmod +x in the Dockerfile, add a shebang, or check the architecture. COPY does not preserve the executable bit from every source.",
      },
      {
        code: "125",
        name: "The runtime itself failed",
        meaning:
          "Docker or the container runtime could not start the container at all. In Kubernetes this surfaces as CreateContainerError or RunContainerError rather than as an exit code, and the reason is in the pod events.",
        action: "Read the events on the pod, not the logs.",
        command: "kubectl describe pod <pod> | sed -n '/Events:/,$p'",
      },
    ],
  },
  {
    title: "Kubernetes reasons, not exit codes",
    blurb:
      "These appear in the same place people look for an exit code and are not exit codes at all. They come from the kubelet and describe why the pod is in the state it is.",
    entries: [
      {
        code: "OOMKilled",
        name: "Terminated by the kernel OOM killer",
        meaning:
          "The container exceeded its memory limit. It appears alongside exit code 137 and is the evidence that distinguishes a memory kill from a failed graceful shutdown. Worth knowing what counts towards the limit: the process, the page cache it causes, and any memory-backed emptyDir, including /dev/shm. A container can be OOMKilled without leaking anything if it writes a large file to a tmpfs.",
        action:
          "Raise limits.memory, or reduce what the process holds. If the workload is a JVM, set the heap relative to the limit explicitly, because older JVMs read the host's memory rather than the cgroup limit and size a heap far larger than the container is allowed.",
        command: `kubectl get pod <pod> -o jsonpath='{.status.containerStatuses[*].lastState.terminated.reason}'`,
      },
      {
        code: "Evicted",
        name: "The kubelet removed the pod to reclaim a resource",
        meaning:
          "The node ran short of memory, disk or inodes and the kubelet evicted pods to recover. Which pods go is decided by QoS class: BestEffort first, then Burstable that exceed their requests, then Guaranteed. So a pod with no resource requests is the first thing killed on a busy node, whatever it is doing.",
        action:
          "Set requests so the workload is not BestEffort. Then find what filled the node: ephemeral storage from logs and emptyDirs is a more common cause than memory.",
        command: `kubectl get events -A --field-selector reason=Evicted
kubectl describe node <node> | grep -A5 Conditions`,
      },
      {
        code: "ContainerStatusUnknown",
        name: "The kubelet lost track of the container",
        meaning:
          "Usually a node that was restarted or lost contact while the pod was running. The container's real fate is not recorded.",
      },
      {
        code: "DeadlineExceeded",
        name: "A Job passed its activeDeadlineSeconds",
        meaning:
          "The Job was given a hard time limit and hit it. This is not a failure of the container: it was still running and was stopped. Note that backoffLimit would not have caught this, because a job that hangs never fails, which is exactly what activeDeadlineSeconds exists for.",
        action:
          "Either the deadline is too short or the job is stuck. Check whether it was making progress at the point it was cut off.",
      },
    ],
  },
];
