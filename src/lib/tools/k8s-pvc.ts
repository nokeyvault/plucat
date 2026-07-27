// PersistentVolumeClaim generator.
//
// A PVC is a dozen lines, and almost everything that decides whether it works
// is not in them: it is on the StorageClass, and in what the storage backend
// can physically do. So the failure mode is never an error message. It is a
// claim that sits in Pending, or a pod that sits in ContainerCreating, for as
// long as somebody leaves it there.
//
// The traps this form is shaped around:
//
//  - **accessModes describe the storage, they do not ask it for anything.**
//    ReadWriteMany on an EBS, GCE PD or Azure Disk class is unsatisfiable, and
//    the claim just stays Pending. The reason exists only as an event, and
//    events are garbage collected after an hour.
//  - **ReadWriteOnce is one node, not one pod.** Several pods on the same node
//    share it happily. The pod on the second node is the one that fails, which
//    is why a Deployment rolling update is where this surfaces.
//  - **volumeBindingMode decides where the disk lands.** Immediate provisions
//    before the pod is scheduled, so in a multi-zone cluster the volume can end
//    up somewhere the pod cannot run. The claim reports Bound throughout.
//  - **Omitted, empty and named storageClassName are three different things.**
//    `""` is not a shorthand for "no opinion": it means no class at all.
//  - **Expansion needs the class to allow it, and shrinking is never possible.**
//
// The backend table below exists so the notes can name the visitor's storage
// rather than lecture about storage in general. It is deliberately small and
// only records the two capabilities that decide whether a claim can ever bind.

import {
  readBool,
  readPairs,
  readText,
  yamlScalar,
  type SpecSection,
} from "./spec-form";
// The pod fragment at the bottom of the output is `#` comment lines, and
// yamlScalar cannot be used there: a quoted scalar inside a comment is text the
// reader has to un-quote by hand. inComment strips the control characters
// instead, which is the only thing that can break the parse from inside a
// comment. It lives in image-pull-secret.ts, where the reasoning is written up.
import { inComment } from "./image-pull-secret";

export interface PvcSpec {
  name: string;
  namespace: string;
  size: string;
  accessMode: string;
  volumeMode: string;
  classMode: string;
  storageClassName: string;
  volumeName: string;
  selectorLabels: Array<[string, string]>;
  backend: string;
  bindingMode: string;
  expansion: string;
  reclaimPolicy: string;
  showMounts: boolean;
  mountPath: string;
}

interface BackendFacts {
  label: string;
  /** Many nodes, all writing. This is the capability people assume and rarely have. */
  rwx: boolean;
  /** Many nodes, reading only. */
  rox: boolean;
  /** Named in the note, so the sentence is about their storage. */
  detail: string;
}

/**
 * What each backend can actually serve.
 *
 * Only backends we are sure about are listed. An unrecognised choice falls
 * through to a note that says to check `kubectl get storageclass` rather than
 * inventing a verdict about a driver we cannot see.
 */
const BACKENDS: Record<string, BackendFacts> = {
  ebs: {
    label: "AWS EBS",
    rwx: false,
    rox: false,
    detail: "An EBS volume attaches to one EC2 instance at a time.",
  },
  "gce-pd": {
    label: "Google Persistent Disk",
    rwx: false,
    // A PD can be attached to many instances read-only, which is the one
    // multi-node mode it genuinely supports.
    rox: true,
    detail: "A persistent disk attaches read-write to one instance at a time.",
  },
  "azure-disk": {
    label: "Azure managed disks",
    rwx: false,
    rox: false,
    detail: "A managed disk attaches to one virtual machine at a time.",
  },
  efs: {
    label: "AWS EFS",
    rwx: true,
    rox: true,
    detail: "EFS is NFS, so many nodes mount the same filesystem.",
  },
  "azure-file": {
    label: "Azure Files",
    rwx: true,
    rox: true,
    detail: "Azure Files is SMB or NFS, so many nodes mount the same share.",
  },
  cephfs: {
    label: "CephFS",
    rwx: true,
    rox: true,
    detail: "CephFS is a shared filesystem, so many nodes mount it at once.",
  },
  nfs: {
    label: "NFS",
    rwx: true,
    rox: true,
    detail: "An NFS export is mounted by as many clients as you point at it.",
  },
  local: {
    label: "local persistent volumes",
    rwx: false,
    rox: false,
    detail:
      "A local volume is a disk on one specific node, and the PV's node affinity pins every pod using it to that node.",
  },
};

export const PVC_SECTIONS: SpecSection[] = [
  {
    legend: "Claim",
    fields: [
      { name: "name", label: "Name", value: "data" },
      {
        name: "namespace",
        label: "Namespace",
        value: "default",
        hint: "A PVC is namespaced and a PersistentVolume is not. A pod can only use a claim in its own namespace.",
      },
      {
        name: "size",
        label: "Requested size",
        value: "10Gi",
        hint: "A minimum, not a cap. Providers round up to their own increments and bill the rounded figure.",
      },
      {
        name: "accessMode",
        label: "Access mode",
        type: "select",
        value: "ReadWriteOnce",
        options: [
          { value: "ReadWriteOnce", label: "ReadWriteOnce: one node, any number of pods on it" },
          { value: "ReadWriteOncePod", label: "ReadWriteOncePod: one pod, enforced (1.29 GA)" },
          { value: "ReadOnlyMany", label: "ReadOnlyMany: many nodes, read only" },
          { value: "ReadWriteMany", label: "ReadWriteMany: many nodes, all writing" },
        ],
        hint: "This describes what the storage can do. Asking for more than the backend supports leaves the claim Pending, not failed.",
      },
      {
        name: "volumeMode",
        label: "Volume mode",
        type: "select",
        value: "Filesystem",
        options: [
          { value: "Filesystem", label: "Filesystem: a formatted, mounted directory" },
          { value: "Block", label: "Block: a raw device, no filesystem" },
        ],
        hint: "Block volumes are mounted with volumeDevices and a devicePath, not volumeMounts. Neither can be changed after creation.",
      },
    ],
  },
  {
    legend: "Storage class",
    hint: "The class is where volumeBindingMode, allowVolumeExpansion and reclaimPolicy live. None of them can be set on the claim.",
    fields: [
      {
        name: "classMode",
        label: "storageClassName",
        type: "select",
        value: "named",
        options: [
          { value: "named", label: "Name a class explicitly" },
          { value: "default", label: "Omit the field: use the cluster default class" },
          { value: "none", label: 'Set it to "": no class, bind to an existing PV only' },
        ],
        hint: 'Omitting the field and setting it to "" are different. The empty string means no dynamic provisioning at all.',
      },
      {
        name: "storageClassName",
        label: "Class name",
        value: "gp3",
        hint: "Used only when a class is named above. A claim naming a class that does not exist stays Pending.",
      },
    ],
  },
  {
    legend: "Bind to a volume that already exists",
    hint: "Leave both blank for normal dynamic provisioning. These only apply when you are matching a pre-created PersistentVolume.",
    fields: [
      {
        name: "volumeName",
        label: "volumeName",
        placeholder: "pv-postgres-01",
        hint: "Pins the claim to one named PV. The PV must be Available and not already claimed by something else.",
      },
      {
        name: "selectorLabels",
        label: "selector.matchLabels",
        type: "textarea",
        rows: 2,
        placeholder: "tier=fast",
        hint: "One key=value per line. A claim with a non-empty selector is never dynamically provisioned, whatever class it names.",
      },
    ],
  },
  {
    legend: "Check it against your storage",
    hint: "Not part of the output. Used to tell you whether this claim can bind at all, and what happens when you delete it.",
    fields: [
      {
        name: "backend",
        label: "Backend behind the class",
        type: "select",
        value: "ebs",
        options: [
          { value: "ebs", label: "AWS EBS (gp2, gp3, io2)" },
          { value: "gce-pd", label: "Google Persistent Disk (pd-balanced, pd-ssd)" },
          { value: "azure-disk", label: "Azure managed disk" },
          { value: "efs", label: "AWS EFS" },
          { value: "azure-file", label: "Azure Files" },
          { value: "cephfs", label: "CephFS or Rook" },
          { value: "nfs", label: "NFS" },
          { value: "local", label: "Local persistent volume" },
          { value: "unknown", label: "Something else, or not sure" },
        ],
      },
      {
        name: "bindingMode",
        label: "Class volumeBindingMode",
        type: "select",
        value: "WaitForFirstConsumer",
        options: [
          { value: "WaitForFirstConsumer", label: "WaitForFirstConsumer: provision once a pod is scheduled" },
          { value: "Immediate", label: "Immediate: provision as soon as the claim exists" },
          { value: "unknown", label: "Not sure" },
        ],
        hint: "kubectl get storageclass -o wide shows it.",
      },
      {
        name: "expansion",
        label: "Class allowVolumeExpansion",
        type: "select",
        value: "true",
        options: [
          { value: "true", label: "true: the claim can be grown later" },
          { value: "false", label: "false or unset: the size is final" },
          { value: "unknown", label: "Not sure" },
        ],
      },
      {
        name: "reclaimPolicy",
        label: "Class reclaimPolicy",
        type: "select",
        value: "Delete",
        options: [
          { value: "Delete", label: "Delete: deleting the claim destroys the disk" },
          { value: "Retain", label: "Retain: the PV and the disk survive" },
          { value: "unknown", label: "Not sure" },
        ],
      },
    ],
  },
  {
    legend: "Pod snippet",
    fields: [
      {
        name: "showMounts",
        label: "Show the matching volumeMount and volumes entries",
        type: "checkbox",
        checked: true,
        hint: "Emitted as comments under the claim, so the output stays one document you can apply as it is.",
      },
      {
        name: "mountPath",
        label: "Mount path",
        value: "/data",
        hint: "With volumeMode: Block this is the devicePath instead, the path the raw device appears at inside the container.",
      },
    ],
  },
];

export const readPvcSpec = (data: FormData): PvcSpec => ({
  name: readText(data, "name", "data"),
  namespace: readText(data, "namespace", "default"),
  size: readText(data, "size", "10Gi"),
  accessMode: readText(data, "accessMode", "ReadWriteOnce"),
  volumeMode: readText(data, "volumeMode", "Filesystem"),
  classMode: readText(data, "classMode", "named"),
  storageClassName: readText(data, "storageClassName"),
  volumeName: readText(data, "volumeName"),
  selectorLabels: readPairs(data, "selectorLabels"),
  backend: readText(data, "backend", "unknown"),
  bindingMode: readText(data, "bindingMode", "unknown"),
  expansion: readText(data, "expansion", "unknown"),
  reclaimPolicy: readText(data, "reclaimPolicy", "unknown"),
  showMounts: readBool(data, "showMounts"),
  mountPath: readText(data, "mountPath", "/data"),
});

/**
 * Which of the three storageClassName cases the output actually lands in.
 *
 * "Name a class" with the name field cleared is treated as omitting the field,
 * not as the empty string. Emitting `storageClassName: ""` there would be the
 * literal reading of the form and would silently switch off dynamic
 * provisioning, which is the exact trap this generator is meant to name rather
 * than spring.
 */
export const classCase = (spec: PvcSpec): "named" | "default" | "none" => {
  if (spec.classMode === "none") return "none";
  if (spec.classMode === "named" && spec.storageClassName !== "") return "named";
  return "default";
};

export const generatePvc = (spec: PvcSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  p("apiVersion: v1");
  p("kind: PersistentVolumeClaim");
  p("metadata:");
  p(`  name: ${yamlScalar(spec.name)}`);
  p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("spec:");

  // accessModes is a list because the API takes a list. In practice one entry
  // is what everybody means: a claim listing several is asking for a volume
  // that supports all of them, not for whichever one is available.
  p("  accessModes:");
  p(`    - ${yamlScalar(spec.accessMode)}`);

  // Written out even for the default, because Filesystem and Block are
  // immutable after creation and a manifest that does not say which one it
  // wants is a manifest nobody can review.
  p(`  volumeMode: ${yamlScalar(spec.volumeMode)}`);

  p("  resources:");
  p("    requests:");
  p(`      storage: ${yamlScalar(spec.size)}`);

  const klass = classCase(spec);
  if (klass === "named") {
    p(`  storageClassName: ${yamlScalar(spec.storageClassName)}`);
  } else if (klass === "none") {
    p("  # An empty string means no class at all, not \"no preference\". Nothing");
    p("  # is provisioned: this binds only to a PV that already exists and");
    p("  # matches on size, access mode and volume mode.");
    p('  storageClassName: ""');
  } else {
    p("  # storageClassName is omitted, so the DefaultStorageClass admission");
    p("  # plugin writes the cluster default into this object as it is created.");
    p("  # With no default class marked, the claim stays Pending.");
  }

  if (spec.volumeName !== "") {
    p(`  volumeName: ${yamlScalar(spec.volumeName)}`);
  }

  if (spec.selectorLabels.length > 0) {
    p("  # A selector only filters PersistentVolumes that already exist. A claim");
    p("  # with a non-empty selector is never dynamically provisioned.");
    p("  selector:");
    p("    matchLabels:");
    spec.selectorLabels.forEach(([key, value]) => p(`      ${key}: ${yamlScalar(value)}`));
  }

  if (spec.showMounts) {
    // Emitted as comments at column zero rather than as a second document.
    // A pod fragment is not a valid object on its own, so appending it after a
    // `---` would produce a file that kubectl rejects. Commented out, the
    // output stays a single applyable manifest and still carries the half of
    // the answer people actually came for.
    const volume = spec.name;
    const block = spec.volumeMode === "Block";
    const readOnly = spec.accessMode === "ReadOnlyMany";

    p("");
    p("# The other half, for the pod that uses this claim. Comments, so this");
    p("# file still applies as it stands.");
    p("#");
    p("#   containers:");
    p("#     - name: app");
    if (block) {
      // Block volumes go in volumeDevices with a devicePath. A pod that puts a
      // Block volume in volumeMounts is rejected by the API server.
      p("#       volumeDevices:");
      p(`#         - name: ${volume}`);
      p(`#           devicePath: ${spec.mountPath}`);
    } else {
      p("#       volumeMounts:");
      p(`#         - name: ${volume}`);
      p(`#           mountPath: ${spec.mountPath}`);
      if (readOnly) p("#           readOnly: true");
    }
    p("#   volumes:");
    p(`#     - name: ${volume}`);
    p("#       persistentVolumeClaim:");
    p(`#         claimName: ${spec.name}`);
    if (readOnly) p("#         readOnly: true");
  }

  return `${out.join("\n")}\n`;
};

export const pvcNotes = (spec: PvcSpec): string[] => {
  const notes: string[] = [];
  const backend = BACKENDS[spec.backend];
  const klass = classCase(spec);
  const mode = spec.accessMode;
  // Two things switch dynamic provisioning off entirely, and when it is off
  // there is no provisioner to raise a ProvisioningFailed event, so the note
  // must not promise one.
  const dynamic = klass !== "none" && spec.selectorLabels.length === 0;

  // --- can this claim bind at all ------------------------------------------

  notes.push(
    "An access mode describes what the storage can do, it is not a request the cluster can grant. It is used to match the claim to a volume and then, for the most part, not enforced at mount time. That is why ReadWriteOnce does not stop two pods on one node writing to the same disk, and why asking for a mode the backend cannot serve produces a claim that waits rather than one that fails.",
  );

  if (backend && mode === "ReadWriteMany" && !backend.rwx) {
    notes.push(
      `${backend.label} cannot serve ReadWriteMany. ${backend.detail} The claim is accepted without complaint and then sits in Pending. ${
        dynamic
          ? "kubectl get pvc shows no reason; the reason is a ProvisioningFailed event, and events are garbage collected after an hour by default, so a claim left Pending since yesterday shows nothing at all."
          : "Nothing here provisions anything, and no pre-created PV can advertise a mode the backend does not have, so there is nothing for this to bind to and no event saying so."
      } ReadWriteMany needs a shared filesystem: EFS or FSx on AWS, Azure Files, CephFS, or an NFS server.`,
    );
    if (spec.backend === "ebs") {
      notes.push(
        "The one exception on EBS is an io2 volume with Multi-Attach, which the EBS CSI driver will serve as ReadWriteMany for volumeMode: Block only. There is no filesystem and no coordination in that arrangement: two nodes putting an ordinary filesystem on one shared block device corrupt it. If what you want is a shared directory, that is EFS, not EBS.",
      );
    }
  }

  if (backend && mode === "ReadOnlyMany" && !backend.rox) {
    notes.push(
      `${backend.label} cannot serve ReadOnlyMany either. ${backend.detail} The claim stays Pending in the same silent way. ReadOnlyMany is worth reaching for only where something else populated the volume first, usually a snapshot or a pre-created PV.`,
    );
  }

  if (backend && mode === "ReadWriteMany" && backend.rwx) {
    notes.push(
      `${backend.label} can serve ReadWriteMany. Expect the behaviour of a network filesystem rather than a disk: per-operation latency instead of per-IO, and locking semantics that depend on the protocol. Anything assuming a local disk, a database above all, should not be on it.`,
    );
  }

  if (!backend) {
    notes.push(
      "We cannot see your cluster, so nothing here checks whether the storage behind this claim can serve the access mode it asks for. kubectl get storageclass -o wide lists the classes and their provisioners, and the driver's documentation states which access modes it supports. That check is worth doing first, because a claim that cannot be satisfied waits instead of failing.",
    );
  }

  // --- what the mode actually means ----------------------------------------

  if (mode === "ReadWriteOnce") {
    notes.push(
      "ReadWriteOnce means one node, not one pod. Any number of pods scheduled onto that node can mount this volume and all write to it. What it stops is a second node attaching it, and that appears on the new pod as a Multi-Attach error and a pod stuck in ContainerCreating. A Deployment with the default RollingUpdate strategy starts the replacement pod before the old one is gone, so the moment the replacement lands on another node it waits. For a single-writer workload on ReadWriteOnce storage, set strategy.type: Recreate, or use a StatefulSet.",
    );
  }

  if (mode === "ReadWriteOncePod") {
    notes.push(
      "ReadWriteOncePod is the only mode that genuinely means one pod. It arrived as alpha in 1.22, was on by default in 1.27 and went GA in 1.29, and it needs a CSI driver that advertises the capability: the removed in-tree volume plugins never did. The API server enforces it, so a second pod referencing the claim stays Pending rather than quietly sharing the disk.",
    );
  }

  if (mode === "ReadOnlyMany") {
    notes.push(
      "The access mode alone does not make the mount read-only. It is used for binding; what actually mounts the volume read-only is readOnly: true on the pod's volume entry, which is why the snippet above sets it. A ReadOnlyMany claim also has to be populated by something first, so it is normally paired with a volume restored from a snapshot or created by hand.",
    );
  }

  // --- storage class --------------------------------------------------------

  if (klass === "named") {
    notes.push(
      `storageClassName is set explicitly, so this claim does not depend on which class happens to be the cluster default today. Check that ${spec.storageClassName} exists in the target cluster: a claim naming a class that is not there stays Pending, and kubectl describe pvc reports storageclass.storage.k8s.io "${spec.storageClassName}" not found.`,
    );
  } else if (klass === "default") {
    notes.push(
      'Omitting storageClassName is not the same as setting it to "". Omitted, the DefaultStorageClass admission plugin fills in whichever class is marked default at the moment the claim is created, and that value is then written into the object permanently: changing the cluster default afterwards does nothing to claims that already exist. If no class is marked default, the claim stays Pending. On most managed clusters the default is the general-purpose SSD class, which for bulk or archival data is several times the price of the alternative.',
    );
    if (spec.classMode === "named") {
      notes.push(
        'The class name field is empty, so the field is omitted rather than emitted as "". Those two mean opposite things, and an empty string here would have switched off dynamic provisioning entirely.',
      );
    }
  } else {
    notes.push(
      'storageClassName: "" means no class at all. Nothing is dynamically provisioned, and this claim binds only to a PersistentVolume that already exists, is Available, and satisfies the size, the access mode and the volume mode. If no such PV exists the claim waits indefinitely, and it will not fall back to the default class.',
    );
  }

  // --- the zone trap --------------------------------------------------------

  if (spec.bindingMode === "Immediate") {
    notes.push(
      "volumeBindingMode: Immediate provisions the volume as soon as the claim is created, before anything knows where the pod will run. In a multi-zone cluster that regularly puts the disk in a zone that has no room for the pod, and the pod then stays Pending with \"node(s) had volume node affinity conflict\". The claim reports Bound the whole time, which is why this gets investigated as a scheduling problem for an hour before anyone looks at the storage.",
    );
  } else if (spec.bindingMode === "WaitForFirstConsumer") {
    notes.push(
      "volumeBindingMode: WaitForFirstConsumer holds provisioning until a pod using the claim is scheduled, so the volume is created in the zone the pod actually landed in. This is what you want on any cluster with more than one zone. The cost is that the claim sits in Pending until some pod references it, which looks broken and is not.",
    );
  } else {
    notes.push(
      "volumeBindingMode lives on the StorageClass, not on the claim, and it decides where a zonal disk is created. Immediate provisions before the pod is scheduled, so the volume can land in a zone the pod cannot be scheduled into and the pod stays Pending forever. WaitForFirstConsumer waits for the pod and avoids it. Check with kubectl get storageclass -o wide, and prefer WaitForFirstConsumer.",
    );
  }

  // --- size, expansion, deletion -------------------------------------------

  if (spec.expansion === "true") {
    notes.push(
      "The class allows expansion, so this claim can be grown later by editing spec.resources.requests.storage upward. It can never be shrunk: the API server rejects a smaller value outright, and the only route down is a new claim and a copy. Growing a volume that is currently mounted usually completes online, but where the driver cannot resize a mounted filesystem the claim sits with a FileSystemResizePending condition until the pod restarts.",
    );
  } else if (spec.expansion === "false") {
    notes.push(
      "Without allowVolumeExpansion: true on the StorageClass this claim cannot be grown at all, and the edit is rejected with a message about the class not supporting resize. The field can be added to the class afterwards, which is the usual way out. Shrinking is never possible on any class, so the size chosen here is a floor forever.",
    );
  } else {
    notes.push(
      "A claim can be expanded only if its StorageClass has allowVolumeExpansion: true, and it can never be shrunk on any class: the API server rejects a smaller value. Check the class before sizing this, because the only way down is a new volume and a copy.",
    );
  }

  notes.push(
    "The size is a minimum, not an allocation. Providers round up to their own increments and bill the rounded figure: EBS in whole GiB, and an Azure premium managed disk is served by the smallest tier that fits, so a 100Gi claim becomes a 128 GiB P10 and is billed as one. Sizing to just above a tier boundary pays for the whole next tier.",
  );

  if (spec.reclaimPolicy === "Delete") {
    notes.push(
      "reclaimPolicy is on the StorageClass, not on the claim, and Delete is the common default. Deleting this PVC therefore deletes the PersistentVolume and the disk behind it, with no grace period and no undo. Deleting the namespace does the same thing without ever mentioning the volume.",
    );
  } else if (spec.reclaimPolicy === "Retain") {
    notes.push(
      "With reclaimPolicy: Retain on the class, deleting this claim leaves the PersistentVolume and the underlying disk in place. Nothing is lost, and nothing is cleaned up either: the PV moves to Released and will not bind to a new claim, even an identical one, until somebody clears spec.claimRef by hand. The disk keeps billing until it is deleted deliberately.",
    );
  } else {
    notes.push(
      "reclaimPolicy is a property of the StorageClass and not of this claim. Delete, the common default, means deleting the PVC destroys the volume and the data. Retain keeps the PV and the disk, which then have to be released and cleaned up by hand. Check which one the class uses before deleting anything.",
    );
  }

  // --- mode and matching ----------------------------------------------------

  if (spec.volumeMode === "Block") {
    notes.push(
      "volumeMode: Block hands the container a raw device with no filesystem on it. The pod entry is volumeDevices with a devicePath, not volumeMounts with a mountPath, and a pod that uses the wrong one is rejected. volumeMode cannot be changed after the claim is created, so switching later means a new claim.",
    );
  }

  if (spec.selectorLabels.length > 0) {
    notes.push(
      "A selector only filters PersistentVolumes that already exist. A claim with a non-empty selector is never dynamically provisioned, whatever class it names, so pairing a selector with a provisioning class leaves the claim Pending with nothing in the events explaining why. To bind to one specific pre-created volume, volumeName is the predictable way to do it.",
    );
  }

  if (spec.volumeName !== "") {
    notes.push(
      `volumeName pins this claim to ${spec.volumeName}. Binding is two-way: that PV must exist, be Available, and not already carry a claimRef pointing at something else, or the claim stays Pending. A PV left Released by a previous claim still has its claimRef and will not rebind until it is cleared.`,
    );
  }

  // --- the symptom people search for ---------------------------------------

  notes.push(
    "A PVC stuck in Terminating is almost always still in use. The kubernetes.io/pvc-protection finalizer holds the object while any pod still lists the claim in spec.volumes, running or not. Find that pod and delete it. Do not strip the finalizer: that deletes the claim while a pod still has the volume, and on a Delete class it takes the disk with it.",
  );

  notes.push(
    "A PVC is namespaced and a PersistentVolume is not. A pod can only reference a claim in its own namespace, so applying this manifest into a second namespace produces a second claim and a second volume rather than shared storage. Sharing across namespaces means a shared filesystem backend and one PV per namespace pointing at it.",
  );

  return notes;
};
