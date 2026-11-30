// Which image each container of a pod runs, for the Containers card and the
// image chip in the page header.

import type { K8sObject } from "@/api/types"
import {
  defaultContainerName,
  podContainers,
  type ContainerKind,
} from "@/utils/podHelpers"

/** The lifecycle state of a container, as one label and the reason behind it. */
export interface ContainerStateView {
  /** `Running`, `Waiting: CrashLoopBackOff`, `Terminated: Completed`, … */
  label: string
  /**
   * The bare reason (`CrashLoopBackOff`), empty when there is none. Colors are
   * decided on this, not on `label`: the status classifier matches whole words,
   * so a prefix like "Terminated: " would hide `OOMKilled` from it.
   */
  reason: string
}

export interface ContainerImage {
  name: string
  kind: ContainerKind
  /** The image as declared in the pod spec; empty when the spec names none. */
  image: string
  /**
   * The digest the runtime resolved the image to (`sha256:…`), or null when the
   * kubelet has not reported one yet — or when `image` already pins exactly
   * this digest, in which case showing it again would only repeat the line above.
   */
  digest: string | null
  /** Null until the kubelet has reported a status for this container. */
  state: ContainerStateView | null
  /** Null until the kubelet has reported a status for this container. */
  restarts: number | null
}

interface StatusLike {
  name?: string
  imageID?: string
  restartCount?: number
  state?: {
    running?: object
    waiting?: { reason?: string }
    terminated?: { reason?: string; exitCode?: number }
  }
}

interface PodSpecLike {
  containers?: Array<{ name?: string; image?: string }>
  ephemeralContainers?: Array<{ name?: string; image?: string }>
  initContainers?: Array<{ name?: string; image?: string }>
}

interface PodStatusLike {
  containerStatuses?: StatusLike[]
  ephemeralContainerStatuses?: StatusLike[]
  initContainerStatuses?: StatusLike[]
}

const SPEC_KEY = {
  container: "containers",
  ephemeral: "ephemeralContainers",
  init: "initContainers",
} as const satisfies Record<ContainerKind, keyof PodSpecLike>

const STATUS_KEY = {
  container: "containerStatuses",
  ephemeral: "ephemeralContainerStatuses",
  init: "initContainerStatuses",
} as const satisfies Record<ContainerKind, keyof PodStatusLike>

// A registry digest always follows an `@`, behind whatever prefix the runtime
// uses (`docker.io/library/nginx@sha256:…` under containerd,
// `docker-pullable://nginx@sha256:…` under docker), so it is searched for rather
// than parsed off a fixed shape. A locally built or imported image has no such
// digest and is known by its bare config id (`docker://sha256:…`, `sha256:…`):
// that is an image id, not something a registry would recognise, and the missing
// `@` is what keeps it from being shown as one.
const DIGEST_RE = /@(sha256:[0-9a-f]{64})/

const SHORT_HEX = 12

function stateOf(status: StatusLike | undefined): ContainerStateView | null {
  const state = status?.state
  if (state === undefined) return null
  if (state.running !== undefined) return { label: "Running", reason: "" }
  if (state.waiting !== undefined) {
    const reason = state.waiting.reason ?? ""
    return { label: reason === "" ? "Waiting" : `Waiting: ${reason}`, reason }
  }
  if (state.terminated !== undefined) {
    const { reason = "", exitCode } = state.terminated
    if (reason !== "") return { label: `Terminated: ${reason}`, reason }
    if (exitCode !== undefined) return { label: `Terminated: exit ${exitCode}`, reason: "" }
    return { label: "Terminated", reason: "" }
  }
  return null
}

/**
 * One row per container, in the order the pickers use (regular, ephemeral,
 * init), joining the spec — which says what was asked for — with the status the
 * kubelet reports back. The join is by kind and name: each kind has its own
 * status list.
 */
export function podContainerImages(pod: K8sObject): ContainerImage[] {
  const spec = (pod.spec ?? {}) as PodSpecLike
  const status = (pod.status ?? {}) as PodStatusLike
  return podContainers(pod).map(({ name, kind }) => {
    const image = spec[SPEC_KEY[kind]]?.find((c) => c.name === name)?.image ?? ""
    const st = status[STATUS_KEY[kind]]?.find((s) => s.name === name)
    const digest = DIGEST_RE.exec(st?.imageID ?? "")?.[1] ?? null
    return {
      name,
      kind,
      image,
      digest: digest !== null && !image.includes(digest) ? digest : null,
      state: stateOf(st),
      restarts: st === undefined ? null : (st.restartCount ?? 0),
    }
  })
}

/** `sha256:` and the first twelve hex characters — what fits on a line. */
export function shortDigest(digest: string): string {
  return digest.slice(0, "sha256:".length + SHORT_HEX)
}

/**
 * An image reference without the noise: the registry host is dropped (the first
 * path segment is a host only when it has a dot or a port, or is `localhost` —
 * otherwise `team/app` would lose its namespace), a digest next to a tag is
 * dropped, and a digest standing alone is cut to twelve characters. The full
 * reference stays available to the caller for a tooltip.
 */
export function shortImage(ref: string): string {
  const at = ref.indexOf("@")
  const name = at === -1 ? ref : ref.slice(0, at)
  const digest = at === -1 ? "" : ref.slice(at + 1)

  const segments = name.split("/")
  const first = segments[0] ?? ""
  const hasRegistry =
    segments.length > 1 && (first.includes(".") || first.includes(":") || first === "localhost")
  const repo = (hasRegistry ? segments.slice(1) : segments).join("/")

  if (digest === "") return repo
  const tagged = (segments[segments.length - 1] ?? "").includes(":")
  return tagged ? repo : `${repo}@${shortDigest(digest)}`
}

export interface PodImageSummary {
  /** The container whose image headlines the page. */
  main: ContainerImage
  /** How many other regular and ephemeral containers there are; init ones do not count. */
  extra: number
  /** Every container as `name: image`, one per line, init ones marked. */
  title: string
}

/**
 * What the page header says about a pod's images: the one the user most likely
 * means — the container `kubectl logs` and exec would pick — plus a count of the
 * rest, and the whole list for a tooltip. Null when there is nothing to show.
 */
export function podImageSummary(pod: K8sObject): PodImageSummary | null {
  const rows = podContainerImages(pod)
  const mainName = defaultContainerName(pod)
  const main = rows.find((r) => r.name === mainName)
  if (main === undefined || main.image === "") return null
  return {
    main,
    extra: rows.filter((r) => r !== main && r.kind !== "init").length,
    title: rows
      .map((r) => `${r.name}${r.kind === "container" ? "" : ` (${r.kind})`}: ${r.image}`)
      .join("\n"),
  }
}
