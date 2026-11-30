import { describe, expect, it } from "vitest"

import type { K8sObject } from "@/api/types"
import {
  podContainerImages,
  podImageSummary,
  shortDigest,
  shortImage,
} from "@/utils/podImages"

const D1 = "a".repeat(64)
const D2 = "b".repeat(64)

function pod(
  spec: unknown,
  status?: unknown,
  annotations?: Record<string, string>,
): K8sObject {
  return { kind: "Pod", metadata: { name: "p", namespace: "ns", annotations }, spec, status }
}

describe("podContainerImages", () => {
  it("lists regular, then ephemeral, then init containers with their spec image", () => {
    const rows = podContainerImages(
      pod({
        containers: [
          { name: "app", image: "nginx:1.27" },
          { name: "proxy", image: "envoy:v1" },
        ],
        initContainers: [{ name: "migrate", image: "migrate:2" }],
        ephemeralContainers: [{ name: "debugger", image: "busybox" }],
      }),
    )
    expect(rows.map((r) => [r.name, r.kind, r.image])).toEqual([
      ["app", "container", "nginx:1.27"],
      ["proxy", "container", "envoy:v1"],
      ["debugger", "ephemeral", "busybox"],
      ["migrate", "init", "migrate:2"],
    ])
  })

  it("joins each container with the status list of its own kind", () => {
    const rows = podContainerImages(
      pod(
        {
          containers: [{ name: "app", image: "nginx:1.27" }],
          ephemeralContainers: [{ name: "debugger", image: "busybox" }],
          initContainers: [{ name: "migrate", image: "migrate:2" }],
        },
        {
          containerStatuses: [
            { name: "app", restartCount: 3, state: { running: {} } },
          ],
          ephemeralContainerStatuses: [
            { name: "debugger", restartCount: 0, state: { running: {} } },
          ],
          initContainerStatuses: [
            {
              name: "migrate",
              restartCount: 1,
              state: { terminated: { reason: "Completed", exitCode: 0 } },
            },
          ],
        },
      ),
    )
    expect(rows.map((r) => [r.name, r.restarts, r.state?.label])).toEqual([
      ["app", 3, "Running"],
      ["debugger", 0, "Running"],
      ["migrate", 1, "Terminated: Completed"],
    ])
  })

  it("has no state and no restart count before the kubelet reports a status", () => {
    const [row] = podContainerImages(pod({ containers: [{ name: "app", image: "nginx" }] }))
    expect(row).toMatchObject({ name: "app", state: null, restarts: null, digest: null })
  })

  it("renders waiting and terminated states with their reason", () => {
    const rows = podContainerImages(
      pod(
        { containers: [{ name: "a", image: "x" }, { name: "b", image: "y" }, { name: "c", image: "z" }] },
        {
          containerStatuses: [
            { name: "a", state: { waiting: { reason: "CrashLoopBackOff" } } },
            { name: "b", state: { terminated: { reason: "OOMKilled", exitCode: 137 } } },
            { name: "c", state: { terminated: { exitCode: 2 } } },
          ],
        },
      ),
    )
    expect(rows.map((r) => r.state)).toEqual([
      { label: "Waiting: CrashLoopBackOff", reason: "CrashLoopBackOff" },
      { label: "Terminated: OOMKilled", reason: "OOMKilled" },
      { label: "Terminated: exit 2", reason: "" },
    ])
  })

  it("falls back to the bare phase when the state carries nothing else", () => {
    const [waiting, terminated] = podContainerImages(
      pod(
        { containers: [{ name: "a", image: "x" }, { name: "b", image: "y" }] },
        {
          containerStatuses: [
            { name: "a", state: { waiting: {} } },
            { name: "b", state: { terminated: {} } },
          ],
        },
      ),
    )
    expect(waiting?.state?.label).toBe("Waiting")
    expect(terminated?.state?.label).toBe("Terminated")
  })

  describe("digest", () => {
    function digestOf(imageID: string, image = "nginx:1.27"): string | null {
      const [row] = podContainerImages(
        pod(
          { containers: [{ name: "app", image }] },
          { containerStatuses: [{ name: "app", imageID, state: { running: {} } }] },
        ),
      )
      return row?.digest ?? null
    }

    it("reads the digest out of both runtime imageID formats", () => {
      expect(digestOf(`docker.io/library/nginx@sha256:${D1}`)).toBe(`sha256:${D1}`)
      expect(digestOf(`docker-pullable://nginx@sha256:${D1}`)).toBe(`sha256:${D1}`)
    })

    it("is null for an empty imageID or one that names no sha256 digest", () => {
      expect(digestOf("")).toBeNull()
      expect(digestOf("docker://not-a-digest")).toBeNull()
      expect(digestOf(`docker.io/library/nginx@sha512:${D1}${D1}`)).toBeNull()
    })

    // A locally built or imported image is known by its config id, not by a
    // registry digest. Shown as one, it would invite comparing it with a digest
    // it can never equal — the config id is not what a registry or a CI log says.
    it("is null for a bare image config id", () => {
      expect(digestOf(`docker://sha256:${D1}`)).toBeNull()
      expect(digestOf(`sha256:${D1}`)).toBeNull()
    })

    // The digest line exists to say what actually runs; repeating what the
    // spec image already says would be noise.
    it("is dropped when the spec image is already pinned by that digest", () => {
      expect(digestOf(`docker.io/library/nginx@sha256:${D1}`, `nginx@sha256:${D1}`)).toBeNull()
      expect(digestOf(`docker.io/library/nginx@sha256:${D1}`, `nginx:1.27@sha256:${D1}`)).toBeNull()
    })

    it("is kept when the spec pins a different digest than the one that runs", () => {
      expect(digestOf(`docker.io/library/nginx@sha256:${D1}`, `nginx@sha256:${D2}`)).toBe(
        `sha256:${D1}`,
      )
    })
  })

  it("tolerates a missing spec, missing status and entries without an image", () => {
    expect(podContainerImages({ kind: "Pod" })).toEqual([])
    const [row] = podContainerImages(pod({ containers: [{ name: "app" }] }, {}))
    expect(row?.image).toBe("")
  })
})

describe("shortImage", () => {
  it("leaves a plain repository and tag alone", () => {
    expect(shortImage("nginx")).toBe("nginx")
    expect(shortImage("nginx:1.27")).toBe("nginx:1.27")
    expect(shortImage("team/app:1.2")).toBe("team/app:1.2")
  })

  it("drops a registry host, with or without a port", () => {
    expect(shortImage("gcr.io/proj/app:1.2")).toBe("proj/app:1.2")
    expect(shortImage("registry.example.com:5000/team/app:1.2")).toBe("team/app:1.2")
    expect(shortImage("localhost/app:1")).toBe("app:1")
    expect(shortImage("localhost:5000/app:1")).toBe("app:1")
  })

  // `team` is a repository namespace, not a host: only a dot, a port or
  // `localhost` marks the first segment as a registry.
  it("does not mistake a repository namespace for a registry", () => {
    expect(shortImage("team/app")).toBe("team/app")
    // `app:1` is a tag, not a port.
    expect(shortImage("app:1")).toBe("app:1")
  })

  it("keeps the tag and drops the digest when both are given", () => {
    expect(shortImage(`docker.io/library/nginx:1.27@sha256:${D1}`)).toBe("library/nginx:1.27")
  })

  it("shortens a digest-only reference to twelve hex characters", () => {
    expect(shortImage(`gcr.io/proj/app@sha256:${D1}`)).toBe(`proj/app@sha256:${"a".repeat(12)}`)
    expect(shortImage(`nginx@sha256:${D1}`)).toBe(`nginx@sha256:${"a".repeat(12)}`)
  })

  it("returns an empty reference unchanged", () => {
    expect(shortImage("")).toBe("")
  })
})

describe("shortDigest", () => {
  it("keeps the algorithm and twelve hex characters", () => {
    expect(shortDigest(`sha256:${D1}`)).toBe(`sha256:${"a".repeat(12)}`)
  })
})

describe("podImageSummary", () => {
  const spec = {
    containers: [
      { name: "app", image: "registry.io/team/app:1.2" },
      { name: "istio-proxy", image: "istio/proxyv2:1.20" },
    ],
    initContainers: [{ name: "migrate", image: "migrate:2" }],
    ephemeralContainers: [{ name: "debugger", image: "busybox" }],
  }

  it("shows the first regular container, counting the other non-init ones", () => {
    const s = podImageSummary(pod(spec))
    expect(s?.main.name).toBe("app")
    expect(shortImage(s?.main.image ?? "")).toBe("team/app:1.2")
    // istio-proxy and the debugger; init containers are not counted.
    expect(s?.extra).toBe(2)
  })

  it("follows the default-container annotation", () => {
    const s = podImageSummary(
      pod(spec, undefined, { "kubectl.kubernetes.io/default-container": "istio-proxy" }),
    )
    expect(s?.main.name).toBe("istio-proxy")
    expect(s?.extra).toBe(2)
  })

  it("lists every container, init ones marked, in the title", () => {
    expect(podImageSummary(pod(spec))?.title).toBe(
      [
        "app: registry.io/team/app:1.2",
        "istio-proxy: istio/proxyv2:1.20",
        "debugger (ephemeral): busybox",
        "migrate (init): migrate:2",
      ].join("\n"),
    )
  })

  it("has nothing to extend for a single-container pod", () => {
    const s = podImageSummary(pod({ containers: [{ name: "app", image: "nginx" }] }))
    expect(s?.extra).toBe(0)
  })

  it("is null when there is no container or no image to show", () => {
    expect(podImageSummary({ kind: "Pod" })).toBeNull()
    expect(podImageSummary(pod({ containers: [{ name: "app" }] }))).toBeNull()
  })
})
