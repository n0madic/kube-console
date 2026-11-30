import { mount } from "@vue/test-utils"
import { describe, expect, it } from "vitest"

import type { K8sObject } from "@/api/types"
import ContainersCard from "@/components/detail/ContainersCard.vue"

const DIGEST = "c".repeat(64)

function mountWith(spec: unknown, status?: unknown) {
  const object: K8sObject = { kind: "Pod", metadata: { name: "p", namespace: "ns" }, spec, status }
  return mount(ContainersCard, { props: { object } })
}

function rowOf(wrapper: ReturnType<typeof mountWith>, name: string) {
  const row = wrapper.findAll("tbody tr").find((r) => r.find("td").text().startsWith(name))
  expect(row, `row for ${name}`).toBeDefined()
  return row!
}

describe("ContainersCard", () => {
  it("renders nothing for an object without containers", () => {
    expect(mountWith(undefined).find("section").exists()).toBe(false)
    expect(mountWith({ nodeName: "n" }).find("section").exists()).toBe(false)
  })

  it("lists every container with its full image", () => {
    const w = mountWith({
      containers: [
        { name: "app", image: "registry.example.com:5000/team/app:1.2" },
        { name: "proxy", image: "envoy:v1" },
      ],
    })
    expect(w.findAll("tbody tr")).toHaveLength(2)
    // The card is where the registry is kept: the header chip drops it.
    expect(rowOf(w, "app").text()).toContain("registry.example.com:5000/team/app:1.2")
    expect(rowOf(w, "proxy").text()).toContain("envoy:v1")
  })

  it("marks ephemeral and init containers, and only those", () => {
    const w = mountWith({
      containers: [{ name: "app", image: "nginx" }],
      ephemeralContainers: [{ name: "debugger", image: "busybox" }],
      initContainers: [{ name: "migrate", image: "migrate:2" }],
    })
    expect(rowOf(w, "app").find("td").text()).toBe("app")
    expect(rowOf(w, "debugger").find("td").text()).toContain("ephemeral")
    expect(rowOf(w, "migrate").find("td").text()).toContain("init")
  })

  it("shows the digest that actually runs, short, with the full one in the title", () => {
    const w = mountWith(
      { containers: [{ name: "app", image: "nginx:1.27" }] },
      {
        containerStatuses: [
          {
            name: "app",
            imageID: `docker.io/library/nginx@sha256:${DIGEST}`,
            restartCount: 0,
            state: { running: {} },
          },
        ],
      },
    )
    const digest = rowOf(w, "app").find('[title="sha256:' + DIGEST + '"]')
    expect(digest.exists()).toBe(true)
    expect(digest.text()).toBe(`sha256:${"c".repeat(12)}`)
  })

  it("does not repeat a digest the image already names", () => {
    const w = mountWith(
      { containers: [{ name: "app", image: `nginx@sha256:${DIGEST}` }] },
      {
        containerStatuses: [
          {
            name: "app",
            imageID: `docker.io/library/nginx@sha256:${DIGEST}`,
            state: { running: {} },
          },
        ],
      },
    )
    expect(rowOf(w, "app").text()).toContain(`nginx@sha256:${DIGEST}`)
    expect(rowOf(w, "app").findAll('[title^="sha256:"]')).toHaveLength(0)
  })

  it("shows the state and the restart count", () => {
    const w = mountWith(
      { containers: [{ name: "app", image: "nginx" }] },
      { containerStatuses: [{ name: "app", restartCount: 7, state: { running: {} } }] },
    )
    const cells = rowOf(w, "app").findAll("td")
    expect(cells[2]!.text()).toBe("Running")
    expect(cells[3]!.text()).toBe("7")
  })

  it("shows dashes while the kubelet has reported nothing", () => {
    const cells = rowOf(
      mountWith({ containers: [{ name: "app", image: "nginx" }] }),
      "app",
    ).findAll("td")
    expect(cells[2]!.text()).toBe("—")
    expect(cells[3]!.text()).toBe("—")
  })

  // The reason decides the color, not the label: the status classifier matches
  // whole words, and "Terminated: OOMKilled" is not one of them.
  it("colors a crash loop and an OOM kill as errors, a running container as neutral", () => {
    const w = mountWith(
      {
        containers: [
          { name: "a", image: "x" },
          { name: "b", image: "y" },
          { name: "c", image: "z" },
        ],
      },
      {
        containerStatuses: [
          { name: "a", state: { waiting: { reason: "CrashLoopBackOff" } } },
          { name: "b", state: { terminated: { reason: "OOMKilled", exitCode: 137 } } },
          { name: "c", state: { running: {} } },
        ],
      },
    )
    const stateClasses = (name: string) => rowOf(w, name).findAll("td")[2]!.classes()
    expect(stateClasses("a")).toContain("text-red-600")
    expect(stateClasses("b")).toContain("text-red-600")
    expect(stateClasses("c")).toContain("text-slate-700")
    expect(stateClasses("c")).not.toContain("text-red-600")
  })

  it("renders registry-supplied text as text, never as markup", () => {
    const w = mountWith({ containers: [{ name: "app", image: "<b>evil</b>:1" }] })
    expect(w.find("b").exists()).toBe(false)
    expect(w.text()).toContain("<b>evil</b>:1")
  })
})
