import { mount } from "@vue/test-utils"
import { describe, expect, it } from "vitest"

import type { K8sObject } from "@/api/types"
import PodImageSummary from "@/components/pod/PodImageSummary.vue"

function mountWith(spec: unknown, annotations?: Record<string, string>) {
  const object: K8sObject = { kind: "Pod", metadata: { name: "p", annotations }, spec }
  return mount(PodImageSummary, { props: { object } })
}

describe("PodImageSummary", () => {
  it("shows the main container's image without its registry", () => {
    const w = mountWith({ containers: [{ name: "app", image: "registry.io:5000/team/app:1.2" }] })
    expect(w.text()).toBe("team/app:1.2")
  })

  it("counts the other regular and ephemeral containers, not the init ones", () => {
    const w = mountWith({
      containers: [
        { name: "app", image: "app:1" },
        { name: "proxy", image: "envoy:v1" },
      ],
      ephemeralContainers: [{ name: "debugger", image: "busybox" }],
      initContainers: [{ name: "migrate", image: "migrate:2" }],
    })
    // Two flex items, spaced by `gap` — not by whitespace in the text.
    expect(w.findAll("span > span").map((s) => s.text())).toEqual(["app:1", "+2"])
  })

  it("shows no count for a single container", () => {
    expect(mountWith({ containers: [{ name: "app", image: "nginx" }] }).text()).toBe("nginx")
  })

  it("lists every container's full image in the tooltip", () => {
    const w = mountWith({
      containers: [{ name: "app", image: "registry.io/team/app:1.2" }],
      initContainers: [{ name: "migrate", image: "migrate:2" }],
    })
    expect(w.attributes("title")).toBe("app: registry.io/team/app:1.2\nmigrate (init): migrate:2")
  })

  it("follows the default-container annotation", () => {
    const w = mountWith(
      {
        containers: [
          { name: "app", image: "app:1" },
          { name: "proxy", image: "envoy:v1" },
        ],
      },
      { "kubectl.kubernetes.io/default-container": "proxy" },
    )
    expect(w.findAll("span > span").map((s) => s.text())).toEqual(["envoy:v1", "+1"])
  })

  it("renders nothing when the pod has no image to show", () => {
    expect(mountWith(undefined).find("span").exists()).toBe(false)
    expect(mountWith({ containers: [{ name: "app" }] }).find("span").exists()).toBe(false)
  })

  it("renders registry-supplied text as text, never as markup", () => {
    const w = mountWith({ containers: [{ name: "app", image: "<b>x</b>" }] })
    expect(w.find("b").exists()).toBe(false)
    expect(w.text()).toContain("<b>x</b>")
  })
})
