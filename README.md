# kube-console

A stateless, self-hosted Kubernetes web console. It's a Vue 3 single-page
app served by a small Go backend that acts as a **constrained,
credential-free reverse proxy** to your kube-apiserver — Kubernetes RBAC and
audit logging stay the single source of truth, and the backend adds no
authorization model of its own.

![kube-console cluster overview: CPU/memory/pod/node gauges, live usage charts and the resource sidebar](screenshot.png)

## Why kube-console

- **Zero backend credentials.** The server never holds a token, a
  ServiceAccount or any cluster secret — see [Security model](#security-model).
- **Stateless.** No database, no session store. Any replica can serve any
  request; scale it like any other web app.
- **Native Kubernetes semantics.** Resource browsing, watch, YAML edit and
  server-side apply all go straight through to the real Kubernetes API — CRDs
  and aggregated APIs work automatically, with no per-resource code.
- **Multi-cluster.** Point it at a kubeconfig with several contexts and every
  cluster becomes switchable in the UI, each with its own login.

## Features

- **Resource explorer** for every built-in and custom resource the cluster
  exposes, discovered automatically (sidebar search, pinning, collapsible
  groups) — CRDs with `additionalPrinterColumns` render with their own
  columns, no configuration needed. The sidebar itself collapses to give wide
  tables the full window, and hides itself automatically on a narrow one,
  where it opens over the content instead.
- **Live-updating lists** backed by the Kubernetes Table API and a watch
  stream, with client-side sort/filter over the whole collection. On the
  events list the Object column links straight to the involved object. The
  namespace, filter and applied label selector live in the URL
  (`?namespace=…&filter=…&selector=…`, defaults omitted), so Back, a reload or
  a shared link reopens the same filtered view. A link without `namespace`
  opens in the recipient's selected namespace.
- **Object detail view**: an Overview tab that renders `spec`/`status` as a
  readable field tree (with a toggle to hide server-added noise) plus a
  Details card for kinds that keep their content outside `spec` (Events,
  StorageClasses, RBAC rules, …), a YAML tab
  with view/edit through server-side apply (dry-run supported; applies with
  `--force-conflicts` semantics, so editing a field owned by another field
  manager takes ownership of it; a Secret's `data` can be edited decoded, as
  plain text, and is re-encoded to base64 on apply), related
  objects (owners, children, Service→Pods, Ingress→backends) and recent
  events.
- **Pods**: a Containers card (image, running digest, state, restarts per
  container), the image in the page header on every tab, environment
  variables resolved from `valueFrom`/`envFrom`
  references, live log streaming (follow mode reconnecting by itself when the
  connection is dropped by an idle timeout, tail from 100 lines up to the
  whole log, search and filter within the loaded log — Ctrl/Cmd+F, Enter to
  jump between hits — download to a file, optional line wrapping, and
  automatic syntax coloring of JSON-lines output), a CPU/memory chart, and a
  browser terminal for `exec` whose session lives as long as the pod page is
  open — switching to another tab only hides it.
- **Workloads** (Deployments, ReplicaSets, StatefulSets, DaemonSets, Jobs,
  Services): a Logs tab streaming any pod they own, picked from a list
  resolved once per page load.
- **Nodes**: CPU/memory charts and Cordon/Uncordon.
- **Day-2 actions** on the object header, each sending the same targeted
  request `kubectl` would: Scale and Restart (Deployment/StatefulSet/
  DaemonSet/ReplicaSet), Trigger now and Suspend/Resume (CronJob/Job), and
  Cordon/Uncordon (Node). A denied action just surfaces the native Kubernetes
  403 — there's no separate permission model to keep in sync.
- **Cluster summary dashboard** with CPU/memory/pod/node usage gauges
  (Metrics Server, when installed) and a cluster-wide **problem pods** table —
  failing, not-ready or stuck pods across all namespaces, with the node each
  one landed on. It stays hidden entirely while nothing is wrong, and pods that
  already failed for good (Evicted, finished Jobs) drop off after a few hours
  so the table cannot turn into permanent noise.
- **Multi-cluster switcher** with a per-cluster session and dark/light theme.
- **AI agent access over MCP** (opt-in): a [Model Context Protocol](#ai-agents-mcp)
  endpoint with read tools (resources, YAML, logs, events, `top`) and, if you
  enable them, write tools that are dry runs until the agent commits — under the
  same bearer-token and RBAC model as the UI.

## Security model

**The backend has zero Kubernetes credentials, ever.**

- The Deployment sets `automountServiceAccountToken: false`; the Helm chart
  creates no RBAC bindings and no ServiceAccount.
- The backend only needs the apiserver URL and a CA bundle. Any credentials
  present in a kubeconfig used for local development are always stripped,
  including in multi-cluster mode. The single exception is the opt-in
  [`--use-kubeconfig-credentials`](#local-development-without-a-token---use-kubeconfig-credentials)
  local mode, which is kubeconfig-only, loopback-only and unavailable in the
  Helm chart.
- Every request is authenticated with **your** bearer token, forwarded
  per-request. The backend never stores, caches or logs tokens, and they
  never appear in a URL. In multi-cluster mode the target cluster is chosen
  by a header naming a server-side registry entry — never a URL — and an
  unrecognized name is rejected before any upstream call.
- The browser keeps bearer tokens in tab-scoped `sessionStorage` with an
  absolute 8-hour TTL, one session per cluster context: a reload keeps you
  signed in, closing the tab or the TTL ends it, and other tabs never see it.
  Tokens never touch `localStorage`, cookies or URLs.
- The exec terminal authenticates over the WebSocket's first message, never
  via URL, query string or subprotocol.
- The `/k8s/*` gateway only forwards to `/version`, `/api`, `/apis` and
  `/openapi`; `exec`, `attach`, `portforward` and `proxy` are blocked at any
  path depth (pod exec only works through the dedicated terminal bridge);
  encoded slashes and dot-segments are rejected; inbound `Cookie`,
  `Referer`, `Origin`, `Impersonate-*` and forwarding headers are stripped;
  protocol upgrades on `/k8s/*` are refused. Upstream errors pass through
  with their native Kubernetes `Status` bodies, and request logs never
  contain headers, bodies or query strings.
- A strict Content-Security-Policy (`script-src 'self'`, no inline scripts)
  and the usual hardening headers (`X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `nosniff`, a restrictive
  `Permissions-Policy`) are set on every response. Kubernetes data is always
  rendered as escaped text, never `v-html`.

### What exposing kube-console exposes

kube-console holds no credentials and cannot read your cluster — but it *is*
a network path to the apiserver. It does not validate bearer tokens before
forwarding: it hands the request to the apiserver and lets the apiserver
judge it (which is what keeps the backend stateless and credential-free).
So **whoever can reach kube-console can reach the apiserver**, at the
request level, with a token of their choosing. They still get nothing without
a valid one — every response is the apiserver's own 401/403 — but if your
apiserver is not otherwise reachable from where kube-console is published,
publishing kube-console removes that network isolation.

Consequences worth planning for:

- Put kube-console behind whatever authenticates the rest of your internal
  tooling (an authenticating proxy, mTLS, a VPN). It is a Kubernetes client,
  not a security perimeter, and it does not replace one.
- `--max-in-flight` bounds how much concurrent work can be pushed through to
  the apiserver. It is not keyed by client address, so it means the same thing
  in every topology — leave it on.
- The IP-keyed limits (`--rate-limit`, `--max-exec-handshakes-per-ip`) are
  **off by default**, and that is deliberate. They can only tell clients apart
  when clients arrive with different addresses; behind an ingress, a VPN or an
  authenticating proxy the whole team shares one address, so a per-IP budget
  denies an attacker nothing — they hold the same key as everyone else — while
  one busy tab can spend the team's allowance and 429 the rest. Turn them on
  where clients really are distinguishable: kube-console published without a
  perimeter (start with `--rate-limit=240 --max-exec-handshakes-per-ip=3`), or
  behind a proxy that forwards a per-client `X-Forwarded-For` whose CIDRs you
  name in `--trusted-proxies`. `X-Forwarded-For` is honored only for
  connections that actually arrive from one of those CIDRs — a request that
  reaches the pod some other way cannot pick its own bucket.
- `--trusted-proxies` assumes two things about the CIDRs you name, and getting
  either wrong silently costs you the limits it enables. **They must contain
  proxies only.** The header is walked right to left and an address inside a
  trusted CIDR is treated as a hop to skip, so a range that also covers your
  clients (`10.0.0.0/8` when the pod network lives there) makes the walk skip
  the real client and adopt the entry to its left — which the client wrote, so
  it can mint a fresh bucket per request. **And those proxies must append a
  per-client entry.** A proxy that forwards only `X-Real-IP`, or none at all,
  leaves nothing to resolve, and every request through it keys on the proxy's
  own address: one shared bucket for the whole team, which one busy tab can
  spend. That is the safe direction of the two, but it is not the per-client
  keying you enabled the CIDRs for.
- A client that stops accepting its response is dropped after 30 seconds of no
  progress, so in-flight slots cannot be held hostage by simply not reading.
  The deadline is per write, not per response: a large download over a slow
  link is unaffected as long as it keeps moving, and an idle watch, log follow
  or terminal writes nothing and is never touched. Such a drop is logged
  (`client stopped reading`) — the request is aborted mid-response, so it would
  otherwise leave no trace at all.
- The effective limits are logged at startup (`abuse limits`), so what is in
  force is never something you have to infer from the absence of 429s.
- Endpoints reachable with no token at all: `/healthz`, `/readyz` (its
  upstream probe is cached, so probe floods are not relayed) and the SPA
  itself. Everything else — including the context list, which is verified
  with a `SelfSubjectReview` before it names any cluster — requires a token
  the apiserver accepts.
- The apiserver's audit log records kube-console's pod IP as the source for
  every request, because client-supplied `X-Forwarded-For` is stripped rather
  than passed on (it would let any client forge `sourceIPs`). Correlate by
  time and identity, not by source IP.

## Get started

Install the Helm chart straight from the registry — no clone, no flags:

```bash
helm install kube-console oci://ghcr.io/n0madic/charts/kube-console \
  --version 0.1.3 --namespace kube-console --create-namespace
```

Chart and image carry the **same** version: a `vX.Y.Z` tag publishes the chart
as `X.Y.Z` with a matching `appVersion`, which is what the chart deploys unless
`image.tag` says otherwise. To install a working copy instead — a local values
change, an unreleased branch — point Helm at the directory, and override the tag
when the image you want is not the one `appVersion` names:

```bash
helm install kube-console deploy/helm/kube-console -f my-values.yaml \
  --set image.tag=master
```

Images are built by CI for `linux/amd64` and `linux/arm64` and pushed to
`ghcr.io/n0madic/kube-console` — `vX.Y.Z` tags publish `X.Y.Z`, `X.Y` and
`latest`, and every push to `master` publishes `master` plus a short-SHA tag.
Release tags are kept forever; the short-SHA ones are pruned to the newest 10.
Chart versions are kept forever as well.

To build the image yourself:

```bash
docker build -t ghcr.io/n0madic/kube-console:0.1.3 .
```

Both build stages run on the host architecture and cross-compile, so
`--platform` costs nothing extra and needs no emulation.

- **Zero connection config needed in-cluster**: the apiserver URL is derived
  from the pod's environment and the CA comes from the `kube-root-ca.crt`
  ConfigMap Kubernetes publishes in every namespace. Override with
  `apiServer=…` and `ca.existingCaConfigMap`/`ca.existingCaSecret` for a
  custom apiserver or CA.
- The chart creates **no** RBAC objects and mounts **no** ServiceAccount
  token. Multiple replicas need no session affinity — the backend is
  stateless.
- Behind an Ingress, raise the WebSocket read/send timeouts so the exec
  terminal survives (see the annotation examples in `values.yaml`).
- Set `networkPolicy.enabled=true` to restrict egress to the apiserver and
  DNS only (`values.yaml` documents the CIDR knobs).

Then open the service in a browser and sign in with any Kubernetes token —
what you can see and do is exactly what that token's RBAC allows.

Building from source, running it locally, or contributing? See
[DEVELOPMENT.md](DEVELOPMENT.md).

## Configuration

Flags take precedence over environment variables.

| Flag | Env | Default | Description |
|---|---|---|---|
| `--api-server` | `KUBE_API_SERVER` | — | kube-apiserver base URL; auto-derived in-cluster from `KUBERNETES_SERVICE_HOST`/`PORT` when unset |
| `--ca-file` | `KUBE_CA_FILE` | — | CA bundle for apiserver TLS verification; defaults in-cluster to the mounted `serviceaccount/ca.crt` when present |
| `--kubeconfig` | `KUBE_CONSOLE_KUBECONFIG` | — | dev only: server URL/CA from kubeconfig, credentials stripped |
| `--context` | `KUBE_CONSOLE_KUBECONTEXT` | — | default kubeconfig context (overrides current-context); every context stays switchable in the UI |
| `--use-kubeconfig-credentials` | `KUBE_CONSOLE_USE_KUBECONFIG_CREDENTIALS` | `false` | local dev only: authenticate upstream with the kubeconfig's own credentials and skip the login page; requires a kubeconfig and a loopback `--listen` (see below) |
| `--cluster-name` | `KUBE_CONSOLE_CLUSTER_NAME` | — | display name of the cluster, shown in the browser page title and at the top of the sidebar; applies to every context (see below) |
| `--listen` | `KUBE_CONSOLE_LISTEN_ADDR` | `:8080` | listen address |
| `--metrics-disable` | `KUBE_CONSOLE_METRICS_DISABLE` | `false` | disable the Metrics Server adapter |
| `--mcp` | `KUBE_CONSOLE_MCP` | `off` | MCP endpoint at `/mcp` for AI agents: `off\|read\|write` (see [AI agents (MCP)](#ai-agents-mcp)) |
| `--exec-disable` | `KUBE_CONSOLE_EXEC_DISABLE` | `false` | disable the exec WebSocket bridge |
| `--max-exec-sessions` | `KUBE_CONSOLE_MAX_EXEC_SESSIONS` | `10` | concurrent exec session limit (counted after a connection authenticates) |
| `--max-exec-handshakes-per-ip` | `KUBE_CONSOLE_MAX_EXEC_HANDSHAKES_PER_IP` | `0` (off) | unauthenticated exec WebSocket connections per client IP; only meaningful when clients have distinct addresses |
| `--allowed-origins` | `KUBE_CONSOLE_ALLOWED_ORIGINS` | — | extra origins for the exec WebSocket (dev) |
| `--max-body-bytes` | `KUBE_CONSOLE_MAX_BODY_BYTES` | `4194304` | request body cap for `/k8s/*` and `/mcp` |
| `--rate-limit` | `KUBE_CONSOLE_RATE_LIMIT` | `0` (off) | per-client requests per minute across `/k8s/*`, `/api/ui/*` and `/mcp`; only meaningful when clients have distinct addresses |
| `--max-in-flight` | `KUBE_CONSOLE_MAX_IN_FLIGHT` | `128` | concurrent non-streaming upstream requests, all clients; watches/log follows/exec get a separate pool 8x this size; `0` disables both |
| `--trusted-proxies` | `KUBE_CONSOLE_TRUSTED_PROXIES` | — | CIDRs of reverse proxies whose `X-Forwarded-For` may set the client IP (honored only for connections arriving from them) |
| `--log-level` | `KUBE_CONSOLE_LOG_LEVEL` | `info` | `debug\|info\|warn\|error` |
| `--log-format` | `KUBE_CONSOLE_LOG_FORMAT` | `text` | `text\|json` |
| `--version` | — | — | print the build version and exit |

The page title names the cluster the tab is on (`<cluster> · kube-console`) so
several open consoles are tellable apart. It follows the active context, except
for names that identify no cluster (`default`, `kubernetes-admin@kubernetes`,
…), where the title stays bare. `--cluster-name` sets the label explicitly for
every context — the in-cluster case, where the single context is synthesized as
`default`. The label is served with the context names, i.e. only to a caller
whose token the apiserver accepted.

A configured `--cluster-name` also shows on the page itself, under the product
name in the sidebar: a tab title is not visible while looking at the page. Only
the configured name appears there — the active context is named by the cluster
switcher right below it, which is hidden when there is only one.

### Which build am I running?

The version is the git tag when the build sits exactly on one (`v0.1.3`), and
the short commit otherwise (`f72a678`) — a build is either a release or a point
on a branch, and nothing in between needs a name. A locally built binary marks
an uncommitted tree with `-dirty`. It shows in four places:

- the sidebar footer, served with the context names like the cluster label;
- `kube-console --version` — the runtime image is distroless with no shell, so
  this is how a container answers without HTTP: `kubectl exec deploy/kube-console
  -- kube-console --version`;
- the startup log line (`kube-console listening … version=…`);
- `GET /healthz`, which needs no token.

Source resolution when `--api-server` is unset: an explicit `--kubeconfig`
wins; otherwise, running in-cluster, the apiserver URL is derived from
`KUBERNETES_SERVICE_HOST`/`PORT`; otherwise the standard kubeconfig is
loaded — `$KUBECONFIG` (colon-separated list), then `~/.kube/config`.
The mounted `serviceaccount/ca.crt` fills an empty `--ca-file` whenever the
process runs in a pod, independently of where the apiserver URL came from —
the two are separate settings, and coupling them meant `--api-server` in a pod
silently fell back to the system roots and failed every request on TLS
verification.
`--context` selects the default context from whichever kubeconfig is used.
Credentials are always stripped regardless of the source — except in the one
local-development mode below.

### Local development without a token: `--use-kubeconfig-credentials`

Normally the kubeconfig gives up only its server URL and CA, so you still paste
a bearer token into the UI for every cluster — even though the same kubeconfig
already holds working credentials. This flag is the explicit opt-out: upstream
requests (proxy, adapters and the exec terminal alike) are made with the
kubeconfig context's **own** credentials, and the SPA skips the login page
entirely, showing the identity the apiserver reports for them. Everything the
kubeconfig can authenticate with works, because client-go handles it: `token`,
`tokenFile`, client certificates and `exec` credential plugins such as
`aws eks get-token` or `gke-gcloud-auth-plugin`.

This is a deliberate exception to "zero backend credentials", so it is fenced
in and the fences are startup errors, not warnings:

- **kubeconfig only.** With `--api-server` the process refuses to start —
  it carries no credentials, and the ServiceAccount token is never read in any
  mode. Running in a pod (`KUBERNETES_SERVICE_HOST` set) is refused too, even
  with a kubeconfig mounted: a pod's loopback is shared with every container in
  it, so a sidecar or a `kubectl debug` container would inherit the kubeconfig.
- **loopback only.** `--listen` must be `127.0.0.1`, `[::1]` or `localhost`
  (any port); `:8080` and `0.0.0.0:8080` are rejected. Anyone who reaches the
  listener acts as the owner of that kubeconfig, on every context in it — the
  same reason `kubectl proxy` binds loopback by default.
- **loopback `Host` only.** Requests whose `Host` header is not a loopback name
  are refused with 403. Binding 127.0.0.1 keeps other machines out but not the
  developer's own browser: a page whose DNS is rebound to 127.0.0.1 arrives
  same-origin, so CORS never applies and the WebSocket origin check passes.
  This is `kubectl proxy`'s `--accept-hosts`, and it is what makes the mode
  safe to leave running.
- **same-origin writes only.** A non-GET request that a browser marks as
  cross-origin (`Sec-Fetch-Site`, else `Origin` vs `Host`) is refused with 403.
  The `Host` check cannot stop a page on another site from POSTing to the real
  `127.0.0.1` name, and an untyped POST is a CORS-simple request — no preflight
  — that the apiserver decodes as JSON: CORS would hide the response, not stop
  the write. Requests carrying neither header (curl, MCP agents) are unaffected.
- A loud `WARN` is logged at startup whenever it is on.
- The Helm chart does not expose it at all.

```bash
go run ./cmd/kube-console --kubeconfig ~/.kube/config \
    --listen 127.0.0.1:8080 --use-kubeconfig-credentials
# or: make run-dev-auth
```

In this mode the browser holds no credential at all: no token reaches
`sessionStorage` (only the selected context name, as always), there is no Sign
out button, and a client cannot choose the identity the apiserver sees — an
inbound `Authorization` header is stripped before the request leaves the
gateway, and an exec auth frame carrying a token is refused outright.

## Multi-cluster

When the resolved kubeconfig has **more than one context**, every context is
exposed and a cluster switcher appears in the sidebar, right below the title.
The default context (`--context`, else the kubeconfig's current-context) is
selected on load. Switching clusters re-scopes the whole UI — sidebar,
resource lists, live watches and metrics charts all follow the selected
cluster.

Authentication is **per cluster**: each context keeps its own bearer token.
Switching to a cluster you haven't signed into yet routes to the login screen
bound to that context; switching back to one you already signed into resumes
without re-login (until its 8h session expires). An expired token for one
cluster never signs you out of the others. The login screen carries the same
cluster picker, so an accidental switch is undone by picking the cluster you
came from — it's still marked "signed in" and needs no token.

A single context (including `--api-server` and in-cluster mode, which
synthesize one `default` context) hides the switcher entirely.

## AI agents (MCP)

kube-console can serve the same cluster to an AI agent over the
[Model Context Protocol](https://modelcontextprotocol.io), at `POST /mcp`. It is
**off by default**; enable it with `--mcp=read` or `--mcp=write` (env
`KUBE_CONSOLE_MCP`, Helm `mcp.mode`).

Only protocol revision **2026-07-28** is served, which is stateless: no
`initialize` handshake, no session, no server-sent event stream — every call is
one self-contained POST, so any replica can answer it. A client still speaking
an earlier revision gets `400`.

### Authentication and cluster selection

Exactly like the UI: each request carries its own `Authorization: Bearer`
token, kube-console forwards it to the apiserver and RBAC decides what
succeeds. The cluster is chosen by the `X-Kube-Context` header (omitted: the
default context). Neither is a tool argument, so one client entry is one
cluster and one identity, and a model cannot switch either.

Give the agent a **dedicated, short-lived token with the least RBAC it
needs** — for read-only use, the built-in `view` ClusterRole (which, among
other things, cannot read Secrets):

```bash
kubectl create serviceaccount ai-agent -n kube-console
kubectl create clusterrolebinding ai-agent-view --clusterrole=view \
  --serviceaccount=kube-console:ai-agent
kubectl create token ai-agent -n kube-console --duration=8h
```

Then register the endpoint with your MCP client as a Streamable HTTP server
with those two headers, for example in a `.mcp.json`:

```json
{
  "mcpServers": {
    "kube-prod": {
      "type": "http",
      "url": "https://kube-console.example.com/mcp",
      "headers": {
        "Authorization": "Bearer ${KUBE_PROD_TOKEN}",
        "X-Kube-Context": "prod"
      }
    }
  }
}
```

Under [`--use-kubeconfig-credentials`](#local-development-without-a-token---use-kubeconfig-credentials)
no token is needed: the agent acts as the kubeconfig owner, like the UI does in
that mode, and `--mcp=write` adds a startup `WARN` saying so.

If kube-console sits behind an authenticating proxy, that proxy must let `/mcp`
through with the `Authorization` header intact — a proxy that authenticates
with its own `Authorization` (or a browser cookie) leaves the agent no way to
present a Kubernetes token.

### Tools

| Tool | Mode | What it does |
|---|---|---|
| `whoami` | read | the identity the token maps to, and the context in use |
| `list_api_resources` | read | resource types with the `apiVersion` + plural `resource` every other tool takes |
| `list_resources` | read | `kubectl get`-style columns, paged (`limit` ≤ 500, `continue`), label/field selectors |
| `get_resource` | read | one object as YAML |
| `get_pod_logs` | read | recent log lines (≤ 2000 lines, ≤ 256 KiB), `previous` for the last crashed instance; never follows |
| `list_events` | read | newest events, optionally for one involved object |
| `top` | read | CPU/memory of pods or nodes from Metrics Server; absent with `--metrics-disable` |
| `apply_manifest` | write | server-side apply of one object; `force` only on request |
| `delete_resource` | write | delete one object (dependents in the background) |
| `scale` | write | set replicas through the `scale` subresource |
| `rollout_restart` | write | restart a Deployment/StatefulSet/DaemonSet like `kubectl rollout restart` |

Write tools are registered only in `write` mode, so a `read` endpoint does not
even list them.

### What the endpoint does and does not do

- **Token passthrough is deliberate.** The MCP security guidance tells servers
  not to forward the client's token upstream; kube-console does exactly that,
  because the apiserver being the only authority — and the backend holding no
  credentials — is the whole design. OAuth for MCP is not implemented. The
  consequence is that the agent holds a real Kubernetes token: scope and
  expire it as above.
- **Browser requests are refused.** Any request carrying an `Origin` header
  gets `403` (agents send none), which also closes DNS rebinding against a
  local instance.
- **Same path policy as the gateway.** Every path a tool builds goes through
  the `/k8s/*` policy, so `exec`, `attach`, `portforward` and `proxy` stay
  unreachable, and there is no exec, watch or port-forward tool.
- **Secrets stay masked.** `get_resource` replaces Secret `data`/`stringData`
  values with their sizes and blanks the `last-applied-configuration`
  annotation on Secrets (it holds the whole manifest, data included);
  `managedFields` are always omitted. There is no tool
  that reveals a Secret value, and write tools never echo the object back.
- **Writes are dry runs until committed.** Every write tool runs with
  `dryRun=All` unless the agent passes `commit: true`, so forgetting the
  argument cannot change anything. Each tool's description tells the model to
  show the dry-run result and ask before committing.
- **Field ownership conflicts are not forced by default.** `apply_manifest`
  applies with `fieldManager=kube-console-mcp` and no `force`, unlike the
  YAML tab. On an object created by client-side `kubectl apply`, changing any
  field it set returns `409` naming the owner; the agent may retry with
  `force: true`, which takes ownership as `kubectl apply --force-conflicts`
  does (and a GitOps controller will revert it on its next sync), and is told
  to do so only after the user confirms.
- **Auditable.** Upstream requests carry `User-Agent: kube-console-mcp/<version>`,
  so the apiserver audit log tells agent actions apart from UI ones; writes are
  owned by `kube-console-mcp` in `managedFields`. kube-console logs one line
  per call — tool, context, outcome, duration — and never the arguments (a
  manifest may hold Secret data) or the error text.
- **Bounded.** `/mcp` spends the same `--rate-limit` and `--max-in-flight`
  budgets as `/k8s/*` and `/api/ui/*`, request bodies are capped by
  `--max-body-bytes`, and every tool bounds what it reads and returns.
- **Tool results are untrusted text.** Logs, events, annotations and object
  fields are written by workloads and other users and can carry instructions
  aimed at the model; the tool descriptions say so. That cannot be filtered
  out — the mitigation is a `read` endpoint, a `view` token and dry runs.

## Known limitations

- Objects or resources literally named `exec`, `attach`, `portforward` or
  `proxy` are unreachable through the gateway (path-segment blocklist).
- `attach`, `cp` and `port-forward` are intentionally not implemented.
- Trailing-slash API paths are rejected by the gateway path policy.
- An RBAC denial for exec arrives *after* the terminal shows "ready" — the
  error frame is rendered in the terminal; this is the native flow.
- Metrics are a live session view only (max 240 samples per series, kept in
  the browser); there is no server-side history.
- List pages load the full collection in 500-object chunks (capped at 5,000
  objects) so client-side sorting covers everything, like
  `kubectl --sort-by`; beyond the cap, pagination is forward-only and "back"
  restarts from the start.
- The MCP endpoint speaks protocol revision 2026-07-28 only and has no OAuth;
  `list_events` picks the newest events from one page of 500.
- Requires Kubernetes ≥ 1.28 (SelfSubjectReview v1). Aggregated discovery
  uses v2 with automatic fallback to legacy discovery for older clusters.

## License

MIT — see [LICENSE](LICENSE). The 24x24 outline glyphs in
`web/src/utils/icons.ts` are Heroicons v2 (Tailwind Labs, MIT); Go modules and
npm packages are fetched at build time and keep their own licenses.
