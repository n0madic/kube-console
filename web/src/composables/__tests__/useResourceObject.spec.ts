import { beforeEach, describe, expect, it, vi } from "vitest"

import { ApiError } from "@/api/http"
import type { K8sObject, ResourceRef } from "@/api/types"

vi.mock("@/api/k8s", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/k8s")>()
  return { ...actual, getObject: vi.fn() }
})

import { getObject } from "@/api/k8s"
import { useResourceObject } from "@/composables/useResourceObject"

const mockedGet = vi.mocked(getObject)
const podsRef: ResourceRef = { group: "", version: "v1", resource: "pods" }

// useResourceObject registers no lifecycle hooks, so it can be exercised
// outside a mounted component.
describe("useResourceObject race guard", () => {
  beforeEach(() => {
    mockedGet.mockReset()
  })

  it("ignores a slow stale response when the target changed mid-fetch", async () => {
    const resolvers: Record<string, (o: K8sObject) => void> = {}
    mockedGet.mockImplementation(
      (_r, _n, name) =>
        new Promise<K8sObject>((res) => {
          resolvers[name] = res
        }),
    )

    let target = { ref: podsRef, namespace: "default" as string | undefined, name: "A" }
    const detail = useResourceObject(() => target)

    const p1 = detail.refresh() // fetch A
    target = { ref: podsRef, namespace: "default", name: "B" }
    const p2 = detail.refresh() // fetch B (newer)

    // Newer (B) resolves first, then the stale (A) resolves last.
    resolvers.B?.({ kind: "Pod", metadata: { name: "B" } })
    await p2
    resolvers.A?.({ kind: "Pod", metadata: { name: "A" } })
    await p1

    expect(detail.object.value?.metadata?.name).toBe("B")
    expect(detail.loading.value).toBe(false)
  })
})

describe("useResourceObject while a load is in flight", () => {
  beforeEach(() => {
    mockedGet.mockReset()
  })

  // Regression: the page keeps rendering `object` until the next one arrives,
  // so the previous object stayed on screen under the new target's header — a
  // pod's image chip, its Overview, its YAML — for as long as the request took.
  it("drops the previous object as soon as the target changes", async () => {
    let target = { ref: podsRef, namespace: "default" as string | undefined, name: "A" }
    const detail = useResourceObject(() => target)

    mockedGet.mockResolvedValueOnce({ kind: "Pod", metadata: { name: "A" } })
    await detail.refresh()
    expect(detail.object.value?.metadata?.name).toBe("A")

    let resolveB: (o: K8sObject) => void = () => {}
    mockedGet.mockImplementationOnce(
      () =>
        new Promise<K8sObject>((res) => {
          resolveB = res
        }),
    )
    target = { ref: podsRef, namespace: "default", name: "B" }
    const pending = detail.refresh()

    expect(detail.object.value).toBeNull()
    expect(detail.loading.value).toBe(true)

    resolveB({ kind: "Pod", metadata: { name: "B" } })
    await pending
    expect(detail.object.value?.metadata?.name).toBe("B")
    expect(detail.loading.value).toBe(false)
  })

  it("drops it for the same name in another namespace too", async () => {
    let target = { ref: podsRef, namespace: "default" as string | undefined, name: "A" }
    const detail = useResourceObject(() => target)

    mockedGet.mockResolvedValueOnce({ kind: "Pod", metadata: { name: "A", namespace: "default" } })
    await detail.refresh()

    mockedGet.mockImplementationOnce(() => new Promise<K8sObject>(() => {}))
    target = { ref: podsRef, namespace: "kube-system", name: "A" }
    void detail.refresh()

    expect(detail.object.value).toBeNull()
  })

  // The other side of the same rule: refreshing the object already on screen
  // must not blank it, or the detail view unmounts — and with it a live exec
  // session and a log stream — on every Refresh click.
  it("keeps the object while the same target is refreshed", async () => {
    const pod: K8sObject = { kind: "Pod", metadata: { name: "A", uid: "u1" } }
    const target = { ref: podsRef, namespace: "default" as string | undefined, name: "A" }
    const detail = useResourceObject(() => target)

    mockedGet.mockResolvedValueOnce(pod)
    await detail.refresh()

    let resolveAgain: (o: K8sObject) => void = () => {}
    mockedGet.mockImplementationOnce(
      () =>
        new Promise<K8sObject>((res) => {
          resolveAgain = res
        }),
    )
    const pending = detail.refresh()

    expect(detail.object.value).toBe(pod)
    expect(detail.loading.value).toBe(true)

    const fresh: K8sObject = { kind: "Pod", metadata: { name: "A", uid: "u1" } }
    resolveAgain(fresh)
    await pending
    expect(detail.object.value).toBe(fresh)
  })

  // A target abandoned mid-load must not leave its predecessor behind either:
  // A -> B (pending) -> back to A must not resurrect A's object from before.
  it("does not bring back an object the page already moved away from", async () => {
    let target = { ref: podsRef, namespace: "default" as string | undefined, name: "A" }
    const detail = useResourceObject(() => target)

    mockedGet.mockResolvedValueOnce({ kind: "Pod", metadata: { name: "A" } })
    await detail.refresh()

    mockedGet.mockImplementationOnce(() => new Promise<K8sObject>(() => {}))
    target = { ref: podsRef, namespace: "default", name: "B" }
    void detail.refresh()

    mockedGet.mockImplementationOnce(() => new Promise<K8sObject>(() => {}))
    target = { ref: podsRef, namespace: "default", name: "A" }
    void detail.refresh()

    expect(detail.object.value).toBeNull()
  })
})

describe("useResourceObject error handling", () => {
  beforeEach(() => {
    mockedGet.mockReset()
  })

  // Regression: a transient failure used to null the object, which unmounts the
  // whole detail view — killing a live exec session or log stream with it.
  it("keeps the object when a refresh of the same target fails", async () => {
    const pod: K8sObject = { kind: "Pod", metadata: { name: "A", uid: "u1" } }
    const target = { ref: podsRef, namespace: "default" as string | undefined, name: "A" }
    const detail = useResourceObject(() => target)

    mockedGet.mockResolvedValueOnce(pod)
    await detail.refresh()
    expect(detail.object.value).toBe(pod)

    mockedGet.mockRejectedValueOnce(new ApiError(500, "internal error"))
    await detail.refresh()

    expect(detail.object.value).toBe(pod) // still on screen, tabs stay mounted
    expect(detail.error.value?.status).toBe(500)
    expect(detail.loading.value).toBe(false)
  })

  it("clears the object when a different target fails to load", async () => {
    let target = { ref: podsRef, namespace: "default" as string | undefined, name: "A" }
    const detail = useResourceObject(() => target)

    mockedGet.mockResolvedValueOnce({ kind: "Pod", metadata: { name: "A" } })
    await detail.refresh()

    target = { ref: podsRef, namespace: "default", name: "B" }
    mockedGet.mockRejectedValueOnce(new ApiError(404, "not found"))
    await detail.refresh()

    // Showing A's data under B's header would be a lie.
    expect(detail.object.value).toBeNull()
    expect(detail.error.value?.status).toBe(404)
  })

  it("clears the object when the same name in another namespace fails", async () => {
    let target = { ref: podsRef, namespace: "default" as string | undefined, name: "A" }
    const detail = useResourceObject(() => target)

    mockedGet.mockResolvedValueOnce({ kind: "Pod", metadata: { name: "A", namespace: "default" } })
    await detail.refresh()

    target = { ref: podsRef, namespace: "kube-system", name: "A" }
    mockedGet.mockRejectedValueOnce(new ApiError(403, "forbidden"))
    await detail.refresh()

    expect(detail.object.value).toBeNull()
  })
})
