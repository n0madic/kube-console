// Detail object state: fetch + manual refresh.

import { ref, shallowRef } from "vue"

import { ApiError, asApiError } from "@/api/http"
import { getObject } from "@/api/k8s"
import type { K8sObject, ResourceRef } from "@/api/types"

interface Target {
  ref: ResourceRef
  namespace: string | undefined
  name: string
}

function targetKey(t: Target): string {
  return [t.ref.group, t.ref.version, t.ref.resource, t.namespace ?? "", t.name].join("/")
}

export function useResourceObject(getTarget: () => Target | null) {
  const object = shallowRef<K8sObject | null>(null)
  const loading = ref(false)
  const error = ref<ApiError | null>(null)

  // Generation guard: when the target changes mid-fetch, a slower stale
  // response must not overwrite the newer one.
  let generation = 0
  // Which target the object currently on screen belongs to.
  let loadedKey: string | null = null

  async function refresh(): Promise<void> {
    const target = getTarget()
    if (target === null) return
    const key = targetKey(target)
    const gen = ++generation
    loading.value = true
    error.value = null
    // The object on screen belongs to another target: drop it now, not when the
    // new one arrives or fails. The page renders whatever `object` holds under
    // the *new* target's header, so keeping the previous one meant a pod's
    // image chip, Overview and YAML describing the wrong pod for as long as the
    // request took — rendering the previous object's data under the new one's
    // header is a lie, loaded or not.
    //
    // Refreshing the target already on screen is the opposite case and keeps
    // its object: the detail view owns live children (a Pod's exec session, its
    // log stream), and clearing the object unmounts them — a Refresh click, or
    // a transient 500 on one, would kill the user's shell. Hence the catch
    // below leaves the object alone: by then it is either that same target's or
    // already gone.
    if (loadedKey !== key) {
      object.value = null
      loadedKey = null
    }
    try {
      const result = await getObject(target.ref, target.namespace, target.name)
      if (gen !== generation) return
      object.value = result
      loadedKey = key
    } catch (e) {
      if (gen !== generation) return
      error.value = asApiError(e)
    } finally {
      if (gen === generation) loading.value = false
    }
  }

  return { object, loading, error, refresh }
}
