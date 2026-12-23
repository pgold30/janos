<div align="center">

<img src="assets/logo.png" alt="Janos" width="160" />

# Janos

**Turn Kubernetes API upgrades into reviewable pull requests**

[Quick start](#quick-start) · [Real diffs](#what-changes-in-git) · [Compare tools](#which-tool-should-i-use) · [Automated PRs](#automated-upgrade-pull-requests) · [Offline validation](#validate-offline)

[![CI](https://github.com/pgold30/janos/actions/workflows/ci.yml/badge.svg)](https://github.com/pgold30/janos/actions/workflows/ci.yml)
[![Live Kubernetes](https://github.com/pgold30/janos/actions/workflows/live.yml/badge.svg)](https://github.com/pgold30/janos/actions/workflows/live.yml)
[![npm](https://img.shields.io/npm/v/@pgold30/janos)](https://www.npmjs.com/package/@pgold30/janos)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE.md)

</div>

When your cluster upgrade is blocked by deprecated APIs, someone still has to change the YAML in Git. Janos finds affected resources, edits the supported ones and explains which decisions need a human. Run it locally or let GitHub Actions open a PR for your team to review.

## Quick start

With Node.js 18 or newer, try these two read-only commands in a repository with manifests under `./k8s`.

```sh
npm install --global @pgold30/janos@3.1.0
janos --audit -d ./k8s --target-version 1.36
janos --diff -d ./k8s --target-version 1.36 --validate-offline
```

Choose your target version. The audit labels each finding **MIGRATE**, **MANUAL** or **DEFER**. For a reviewed local migration, replace `--diff` with `--interactive`. A plain `janos -d ./k8s` writes changes in place and attempts all supported migrations.

**Try the included example.** Run `npm ci` in a checkout, then `node bin/janos.js --diff -d examples/hpa --target-version 1.36 --validate-offline`. No cluster credentials are needed.

## What changes in Git

### A Deployment from Sock Shop

Janos opened a PR against a private copy of [these historical Sock Shop manifests](https://github.com/microservices-demo/microservices-demo/tree/9fc41a293ad86cdfaf46abf991cd24b04cf7c238/deploy/kubernetes/manifests). This is the actual [front-end Deployment](https://github.com/microservices-demo/microservices-demo/blob/9fc41a293ad86cdfaf46abf991cd24b04cf7c238/deploy/kubernetes/manifests/front-end-dep.yaml) patch. The new selector comes from the existing pod labels. The container configuration stays intact.

```diff
@@ -1,10 +1,13 @@
 ---
-apiVersion: extensions/v1beta1
+apiVersion: apps/v1
 kind: Deployment
 metadata:
   name: front-end
   namespace: sock-shop
 spec:
+  selector:
+    matchLabels:
+      name: front-end
   replicas: 1
   template:
     metadata:
@@ -46,4 +49,4 @@ spec:
           initialDelaySeconds: 30
           periodSeconds: 3
       nodeSelector:
-        beta.kubernetes.io/os: linux
+        kubernetes.io/os: linux
```

The first implementation produced 933 added and deleted lines across 18 files, mostly from reformatting. The final patch had **98 additions and 37 deletions** for the same 18 Deployments. Running the Action again left the existing PR unchanged.

### A HorizontalPodAutoscaler

Changing the API version alone leaves the CPU target in the old layout. The [tested HPA example](examples/hpa/legacy.yaml) keeps the 70% target and moves it into the structure expected by `autoscaling/v2`.

```diff
@@ -1,4 +1,4 @@
-apiVersion: autoscaling/v2beta1
+apiVersion: autoscaling/v2
 kind: HorizontalPodAutoscaler
 metadata:
   name: web
@@ -13,4 +13,6 @@ spec:
     - type: Resource
       resource:
         name: cpu
-        targetAverageUtilization: 70
+        target:
+          type: Utilization
+          averageUtilization: 70
```

### When Janos stops

An empty `spec.selector: {}` in a `policy/v1beta1` PodDisruptionBudget selects zero pods. In `policy/v1` it selects every pod in the namespace. Janos flags the resource for manual review and leaves it unchanged. The PR workflow sets aside the whole file. See the [Kubernetes migration guide](https://kubernetes.io/docs/reference/using-api/deprecation-guide/#poddisruptionbudget-v125).

## Which tool should I use?

**Choose Janos when you own the YAML in Git and want a patch your team can review.** For other tasks, these tools fit different parts of an upgrade.

| Tool | Best fit | What you get | Where Janos fits |
| --- | --- | --- | --- |
| **Janos** | Upgrade Git-tracked manifests for a Kubernetes target | Local diff, in-place edits or a validated GitHub PR | Built-in rules can change fields and API versions. Ambiguous changes go to review. |
| [Pluto](https://pluto.docs.fairwinds.com/advanced/) | Check deprecations against independent component versions | Findings for configured targets | Use Pluto for component-specific checks and Janos to edit supported source files. |
| [Kube No Trouble](https://github.com/doitintl/kube-no-trouble) | Investigate deployed resources and Helm release evidence | A cluster deprecation inventory | Locate the owning repository, then use Janos to propose the source change. |
| [Kubeconform](https://github.com/yannh/kubeconform#overriding-schemas-location) | Validate manifests against custom or remote schemas | Schema validation results | Janos bundles Kubernetes 1.34–1.36 schemas. Use Kubeconform for additional CRD schemas. |
| [kubectl convert](https://kubernetes.io/docs/reference/using-api/deprecation-guide/#migrate-to-non-deprecated-apis) | Convert an object to a specified API version | Converted manifest output | Janos scans a directory, groups changes for review and checks pending work in CI. |
| [ingress2gateway](https://github.com/kubernetes-sigs/ingress2gateway) | Translate controller-specific Ingress features | Gateway API resources and translation diagnostics | Janos generates starter routes. Use a provider-aware conversion for controller-specific behavior. |
| [Helm mapkubeapis](https://github.com/helm/helm-mapkubeapis) | Repair stored Helm release metadata | Updated Helm release history | Janos can audit rendered charts and edit some literal template versions. It does not repair release history. |

Janos uses one Kubernetes target. Gateway API and ecosystem CRDs have independent release schedules, so check the versions installed in your cluster. The PR Action works on tracked plain YAML. Render Helm templates and Kustomize overlays separately when you need to inspect their final output.

## Evidence and limits

| Test | Result | What it establishes |
| --- | --- | --- |
| [Five public repositories](scripts/check-real-manifests.js) | 296 files, 22 edited resources, zero second-run edits | All 22 changed resources passed offline checks. Four files retained unrelated ConfigMap errors. Five malformed files were reported. |
| Sock Shop GitHub Action | One PR, 18 changed files, zero duplicate PRs | The bot created and refreshed a PR on an isolated copy. No upstream project was changed. |
| [Live Kubernetes matrix](https://github.com/pgold30/janos/actions/runs/51381890793) | Kubernetes 1.34, 1.35 and 1.36 | Each API server accepted 37 resources in dry-run and rejected an invalid CronJob. A separate smoke Deployment rolled out successfully. |

The historical Sock Shop images were never run. Check your own admission policies and workload behavior before deploying. [Reproduce the field test](#reproduce-the-field-test) or [inspect the live checks](#live-kubernetes-checks).

## Read the audit report

From a checkout of this branch with Node.js 18 or newer, run the following commands. The examples stay unchanged.

```sh
npm ci
node bin/janos.js --audit -d examples --target-version 1.25
node bin/janos.js --diff -d examples --target-version 1.25
```

The [six example files](examples/README.md) include two current manifests and four findings.

| Finding | Action | What to review |
| --- | --- | --- |
| CronJob | MIGRATE | Check the change to `batch/v1` and the retained comment. |
| HorizontalPodAutoscaler | MIGRATE | Check the new metric target in `autoscaling/v2`. |
| CustomResourceDefinition | MANUAL | Supply a structural schema for each version. |
| PodSecurityPolicy | MANUAL | Choose an admission policy. There is no direct replacement API. |

Run the audit again with `--target-version 1.24`. The CronJob now shows **DEFER** because its API is still served at that target. Without an explicit target, Janos attempts all supported migrations. Status uses 1.36 as the default reference. **MIGRATE** means Janos has an edit to propose. Validate the output against your target cluster before deploying.

## Validate offline

Preview a migration and validate its proposed output without writing files or contacting a cluster.

```sh
node bin/janos.js -d examples/cronjob --target-version 1.36 --validate-offline --diff
node bin/janos.js -f examples/hpa/migrated.yaml --target-version 1.36 --validate-offline --check
```

For plain YAML files and directories, `--validate-offline` checks proposed output and unchanged resources with the [bundled strict schemas](src/schemas/README.md). Select **1.34**, **1.35** or **1.36**. Patch targets use the corresponding minor's .0 snapshot. Unknown resource types, including custom resources without bundled schemas, unsupported targets, malformed fields and manual migrations fail the command. No schema downloads or kubectl installation are needed after installing dependencies.

Use `--diff` or `--dry-run` for a read-only preview. Use `--check` to also fail on pending edits. Without these flags the CLI writes files after they pass, one file at a time. Schema checks cover required fields, types and unknown fields where the schema disallows them. They cannot establish admission policy, runtime behavior, field immutability or all semantic constraints. Format annotations are not enforced. For a cluster check, add `--validate` with a trusted kubeconfig.

## Automated upgrade pull requests

Copy this workflow into `.github/workflows/janos.yml` in the repository that owns your manifests. Change `deploy/k8s` and the target to match that repository. It previews on manual runs by default and proposes changes on Mondays. To try it without writes, remove the schedule and set permissions to `contents: read` until ready.

```yaml
name: Kubernetes upgrade
on:
  schedule:
    - cron: '17 8 * * 1'
  workflow_dispatch:
    inputs:
      preview:
        description: Preview without creating a PR
        type: boolean
        default: true

permissions:
  contents: write
  pull-requests: write
concurrency: janos-upgrade

jobs:
  upgrade:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09
        with:
          persist-credentials: false
      - uses: pgold30/janos/upgrade-pr@b7ed35680f1b1b32c70a5a89f05a4fb2337204ab
        with:
          path: deploy/k8s
          target-version: '1.36'
          preview: ${{ github.event_name == 'workflow_dispatch' && inputs.preview }}
```

The [upgrade Action](upgrade-pr/action.yml) needs a clean checkout. It processes tracked YAML under a relative directory using built-in migration rules and the directory's ignore patterns. Use letters, digits, underscores, literal plus signs (as in `deploy/1.8+`), dots and hyphens in paths, starting each segment with a letter, digit or underscore. Symlinked directories, custom migration rules and unrendered Helm edits are excluded. If a file needs manual work, the entire file is set aside and listed in the job summary.

The planner checks every resource in each proposed file before writing. An invalid **edited resource**, an unknown schema or a changed resource count blocks the batch. If an invalid resource has exactly the same parsed value at the same position in the original file, the Action reports the existing issue and allows independent edits. For example, an unchanged ConfigMap with an empty `data:` field can be flagged while a webhook in the same file is upgraded. The standalone `--validate-offline` command still fails that whole file.

The planner skips malformed files, reports parser codes and line numbers when available, and continues scanning. It fails if every scanned file is malformed. A directory `--audit` also continues, retains findings from readable manifests, and exits nonzero for an incomplete scan. JSON reports include an `errors` array for skipped files. `filesScanned` counts successfully audited files.

A clean run with no edits creates no PR. Otherwise the Action uses [create-pull-request](https://github.com/peter-evans/create-pull-request) to create or update one branch per target and directory. It never merges or deploys. Outputs are `changed-files`, `skipped-files`, `existing-errors` (affected unchanged resources in proposed files) and `pull-request-url`.

Write mode only runs on scheduled or manual default-branch events. Keep the write-capable workflow restricted to trusted code. For the default token, enable **Allow GitHub Actions to create and approve pull requests** in the consuming repository's Actions settings if permitted. See [GitHub's workflow permissions](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository). The Action only creates or updates PRs. If your organization requires a separate identity, supply a scoped GitHub App installation token through the `token` input.

## Reproduce the field test

From a checkout with dependencies installed, run `node scripts/check-real-manifests.js`. This optional test uses Git and network access to fetch [five pinned public repositories](scripts/check-real-manifests.js) into disposable directories. It checks the Kubernetes 1.36 audit, PR preview, actual local edits and repeat runs. It never pushes to those repositories.

Across 296 YAML files, the test expects 22 validated resource edits. Eighteen edited files pass whole-file checks. Four ingress-nginx files retain an existing ConfigMap issue. The audit reports five malformed files in the Kubernetes examples archive. No second run should produce edits. These checks do not test cluster admission or deployment.

## Live Kubernetes checks

The [admission and rollout workflow](.github/workflows/live.yml) starts independent kind clusters for Kubernetes 1.34, 1.35 and 1.36. It migrates 18 Deployments in a [pinned Sock Shop snapshot](https://github.com/microservices-demo/microservices-demo/tree/9fc41a293ad86cdfaf46abf991cd24b04cf7c238/deploy/kubernetes/manifests), checks all 37 resources by server dry-run and verifies that a rejected CronJob leaves the source untouched. Only a separate smoke Deployment runs, using the cluster's preloaded pause image.

Create the required namespaces before validating a multi-file application. A server dry-run of a Namespace does not create it for the next request. The summary counts offline checks, server dry-runs and file failures separately.

For legacy workloads moving to `apps/v1`, Janos also upgrades `beta.kubernetes.io/os` and `beta.kubernetes.io/arch` in the pod template's node selector. Conflicting old and new values require review. For simple workloads, Janos verifies that a focused text edit produces exactly the planned YAML values before using it.

## CLI workflows

The commands below use the installed CLI. For a one-off run, use `npm exec --yes --package=@pgold30/janos@3.1.0 -- janos --audit -d ./k8s`. From source, run `npm ci` and substitute `node bin/janos.js` for `janos`.

### 1. Audit for Deprecated APIs (Read-Only)
Find out what will break in your repository or running cluster without changing a single file:
```sh
# Audit all YAML manifests in a directory:
janos --audit -d ./k8s

# Audit an active Kubernetes cluster directly via kubectl:
janos --cluster --audit

# Include cluster-scoped kinds (CRDs, Webhooks, StorageClasses, ClusterRoles, FlowSchemas):
janos --cluster --cluster-scoped --audit

# Also decode Helm v3 release Secrets for original deployed manifests:
janos --cluster --cluster-scoped --helm-releases --audit

# Focus only on APIs completely removed in your target version:
janos --audit -d ./k8s --target-version 1.25 --only-removed

# Show all findings, but fail CI only if REMOVED APIs exist:
janos --audit -d ./k8s --target-version 1.25 --check --fail-on removed

# Include built-in ecosystem CRD rules (cert-manager, Istio, Traefik, External Secrets, Kyverno):
janos --audit -d ./k8s --include-ecosystem

# Export SARIF 2.1.0 for GitHub Code Scanning:
janos --audit -d ./k8s --format sarif --output-file janos.sarif
```

Cluster mode queries workload, networking, RBAC, and coordination kinds through `kubectl`. Add `--cluster-scoped` to also audit cluster-scoped resources (CRDs, Webhooks, IngressClasses, PriorityClasses, StorageClasses, ClusterRoles/Bindings, FlowSchemas, PriorityLevelConfigurations), skipping any kind that is unavailable or restricted by RBAC without aborting the scan. For each returned resource it prefers a matching `kubectl.kubernetes.io/last-applied-configuration` manifest, then falls back to the served API if that annotation is missing or invalid. Add `--helm-releases` to also decode deployed Helm v3 release Secrets (`sh.helm.release.v1.*`) for original rendered manifests. Reports show the coverage counts; a served API cannot establish which version was originally applied. Use `--cluster --audit --check --require-original` to fail when any original manifest is unavailable.

Use `--format json` for the per-finding `action`, optional manual `reason`, and source `line` when available. `--audit --check` evaluates API status. A migration `--check` evaluates pending edits and manual work. To gate CI on removals alone, set an explicit target and use `--audit --check --fail-on removed`.

### 2. Preview Changes with Colored Diff (`--diff`)
See the exact unified diff before modifying anything:
```sh
janos -d ./k8s --dry-run --diff
```

### 3. Migrate In-Place
Upgrade supported manifests after reviewing the diff. Comments on unchanged YAML nodes are retained; transformed sections may be reformatted:
```sh
# Option A: Automatic in-place migration across the entire directory:
janos -d ./k8s

# Option B: Interactive mode — review & confirm each file (y/n/d/a/q):
janos -d ./k8s -i

# Option C: Migrate and validate against a test cluster via server dry-run:
janos -d ./k8s --validate
```

**Validation is per file.** For plain YAML migrations with `-f` or `-d`, `--validate` sends the entire changed file to the selected Kubernetes API server using [server dry-run](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_apply/). A rejected file stays untouched. Earlier successful writes remain. Preview with `--dry-run --validate` first. Use a trusted kubeconfig. Unrendered templates, generated Gateway output, audit, stdin, chart, Kustomize and live cluster modes do not support this flag.

*In interactive mode (`-i`), Janos prompts for each changed file (`[y]es, [n]o, [d]iff, [a]ll, [q]uit`). Resources requiring manual migration are reported and left unchanged; `--check` exits nonzero for them.*

### 4. Gate to Your Target Cluster Version (`--target-version`)
Upgrading from 1.22 to 1.25? Don't prematurely apply 1.26 or 1.29 changes. Gate migrations strictly to your cluster's target version:
```sh
janos -d ./k8s --target-version 1.25 --dry-run --diff
```

### 5. Convert Ingress to Gateway API (`--ingress-to-gateway`)
Modernize legacy Ingresses into Gateway API `HTTPRoute` resources (with path matching, rewrites, and SSL redirect filters):
```sh
# Generate HTTPRoute alongside your Ingress:
janos --ingress-to-gateway -f ingress.yaml

# Generate HTTPRoute AND companion Gateway resource:
janos --ingress-to-gateway --generate-gateway -f ingress.yaml --out gateway.yaml
```

The generated file is separate from the source Ingress. The default name is `ingress.gateway.yaml`. Multi-host Ingresses are split into isolated per-host `HTTPRoute` resources, multi-host `spec.tls` entries generate per-host HTTPS listeners, and `permanent-redirect` URLs are parsed into `RequestRedirect` fields. Janos warns on named service ports, regex capture groups in `rewrite-target`, and unsupported provider annotations. Review `parentRefs`, Gateway class, TLS, backend ports, and annotation translations before applying it. Use `--dry-run` or `--check` to avoid writing output.

For controller-specific annotations or CRDs, also run [ingress2gateway](https://github.com/kubernetes-sigs/ingress2gateway) with the provider that owns the Ingress. For example, with its `ingress-nginx` provider installed:

```sh
ingress2gateway print --providers=ingress-nginx --input-file=ingress.yaml > ingress-provider.gateway.yaml
```

Compare its output and untranslated-feature warnings with Janos's starter route before choosing what to apply. Check ingress2gateway's current [supported providers](https://github.com/kubernetes-sigs/ingress2gateway#supported-providers) for your controller.

### 6. Track Provenance & Keep Git Blame Clean (`--annotate`, `--git-blame-ignore`)
Keep track of what changed without polluting your git history:
```sh
# Stamp upgraded resources with metadata annotations:
janos -d ./k8s --annotate

# Append inline comments showing the replaced API version:
janos -d ./k8s --annotate-inline

# Create a blame-ignore file while migrating:
janos -d ./k8s --git-blame-ignore
# After committing, add that commit's SHA to .git-blame-ignore-revs.
```

With `--annotate` (or `--stamp`), Janos embeds provenance metadata:
```yaml
metadata:
  annotations:
    janos.io/migrated-from: "batch/v1beta1"
    janos.io/migrated-at: "2026-09-16"
    janos.io/upgraded-by: janos
```
And with `--annotate-inline`:
```yaml
apiVersion: batch/v1 # [janos]: migrated from batch/v1beta1
kind: CronJob
```

### 7. Custom Rules & Ecosystem CRDs (`.janos.yaml` & `--include-ecosystem`)
Place a `.janos.yaml` (or `.janos.yml`) in your repository root (or pass `--config <file>`) to configure defaults and add custom CRD migration rules:

```yaml
includeEcosystem: true
targetVersion: "1.34"
failOn: removed
rules:
  - kind: Widget
    legacy:
      - acme.io/v1alpha1
      - acme.io/v1beta1
    target: acme.io/v1
    removedIn: "1.34"
```

With `--include-ecosystem` (or `includeEcosystem: true`), Janos also detects and upgrades common ecosystem CRDs without colliding with core Kubernetes kinds:
- **cert-manager**: `Certificate`, `Issuer`, `ClusterIssuer`, `CertificateRequest`, `Order`, `Challenge` (`v1alpha2`/`v1alpha3`/`v1beta1` → `v1`)
- **External Secrets Operator**: `ExternalSecret`, `SecretStore`, `ClusterSecretStore` (`v1alpha1`/`v1beta1` → `v1`)
- **Traefik**: `IngressRoute`, `IngressRouteTCP`, `IngressRouteUDP`, `Middleware`, `TLSOption`, `ServersTransport` (`traefik.containo.us/v1alpha1` → `traefik.io/v1alpha1`)
- **Istio**: `VirtualService`, `DestinationRule`, `Gateway`, `ServiceEntry`, `Sidecar`, `AuthorizationPolicy`, `PeerAuthentication`, `RequestAuthentication` (`v1alpha3`/`v1beta1` → `v1`)
- **Kyverno**: `ClusterPolicy`, `Policy` (`kyverno.io/v1alpha2` → `kyverno.io/v1`)

---

## 🔧 Advanced Usage & Integrations

*(For GitOps pipelines, Helm charts, Unix streams, and automated CI/CD pull request checks)*

### 1. ⎈ Helm Chart, Template & Kustomize Support
Janos provides native support for Helm and Kustomize without breaking Go template syntax:
- **Render & Audit Helm Charts**:
  ```sh
  janos --chart ./charts/my-app --audit
  janos --chart ./charts/my-app --values ./prod-values.yaml --audit --format markdown
  ```
- **Render & Audit Kustomize Overlays (`-k` / `--kustomize`)**:
  Renders overlays via `kustomize build` or `kubectl kustomize` for audit, diff, check, or migration:
  ```sh
  janos --kustomize ./overlays/production --audit
  janos -k ./overlays/production --diff --target-version 1.32
  ```
- **Migrate Raw Helm Templates In-Place**:
  Updates literal `apiVersion` lines for simple rules inside `templates/*.yaml` while keeping `{{ ... }}` Go expressions untouched. Structural cases are reported for manual review. Render and validate the chart afterward:
  ```sh
  janos -d ./charts/my-app/templates
  ```

### 2. 🚰 Unix Piping & Stream Processing (`-`)
Pipe rendered output from `helm`, `kustomize`, or `cat` directly through Janos:
```sh
# Audit Helm template stream:
helm template my-release ./charts/my-app | janos - --audit --format markdown

# Diff Kustomize build stream:
kustomize build overlays/production | janos - --diff

# Stream and save upgraded manifests:
cat legacy-deploy.yaml | janos - > modern-deploy.yaml
```

### 3. 🤖 GitHub Actions CI
Automatically scan pull requests in CI and block deprecated APIs:
```yaml
name: Kubernetes Deprecation Gate

on: [pull_request]

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Audit Kubernetes Manifests
        uses: pgold30/janos@b7ed35680f1b1b32c70a5a89f05a4fb2337204ab
        with:
          path: './k8s'
          args: '--audit --format markdown'
          check: 'true'
          target-version: '1.25'
```
*Janos emits GitHub Actions warning annotations with line numbers and writes markdown reports to the job summary. Pass `args: '--audit --format sarif --output-file janos.sarif'` to generate a report for a separate code-scanning upload step. The Action installs its Node dependencies when it runs. `args` accepts whitespace-separated flags and values; paths with spaces belong in the dedicated `path`, `chart`, `kustomize`, or `values` inputs.*

### 4. 🪝 Pre-commit Hook Integration
Block deprecated manifests from ever being committed to git. Add to `.pre-commit-config.yaml`:
```yaml
repos:
  - repo: https://github.com/pgold30/janos
    rev: b7ed35680f1b1b32c70a5a89f05a4fb2337204ab
    hooks:
      - id: janos-audit     # Read-only verification before commit
      # - id: janos-migrate # Or auto-migrate in-place before commit
```

The hooks process every filename passed by pre-commit, including filenames containing spaces. The migration hook checks each file again after writing and fails if manual work remains.

### 5. 🌐 Cluster Filters & Exporting
```sh
# Filter live cluster audit to a single namespace:
janos --cluster --namespace staging --audit

# Require stored original manifests for every collected resource in CI:
janos --cluster --audit --check --require-original

# Specify a custom kubeconfig file:
janos --cluster --kubeconfig ~/.kube/staging-config --audit

# Save audit report directly to a file:
janos --audit -d ./k8s --format markdown --output-file audit-report.md
```

### 6. 🐳 Docker (`ghcr.io`)
For CI runners without Node.js, use the [release container](https://github.com/pgold30/janos/pkgs/container/janos).
```sh
# Audit manifests from container (mount local directory):
docker run --rm -v $(pwd)/k8s:/var/janos ghcr.io/pgold30/janos:3.1.0 --audit -d /var/janos

# Audit running cluster from container (mount kubeconfig):
docker run --rm -v ~/.kube:/home/node/.kube:ro ghcr.io/pgold30/janos:3.1.0 --cluster --audit
```

---

## 🛠️ CLI Options Reference

```text
Usage:
  janos [options] [path]
  <stream> | janos - [options]

Core Options:
  -f, --file <file>             Target single manifest file to convert ('-' for stdin)
  -d, --dir <dir>               Target directory to recursively scan and convert
  -i, --interactive             Interactive mode: confirm each file modification (y/n/d/a/q)
      --stdin                   Read manifests from standard input (pipe)
  -n, --dry-run                 Preview changes without modifying files
      --diff                    Preview a unified diff without writing manifests
  -c, --check                   CI mode: exit 1 if any files need migration, 0 if clean

Audit & Filter Options:
      --audit, --scan           Pluto-style read-only audit: scan and print summary table
      --target-version <ver>    Gate migrations up to a specific Kubernetes version (e.g. 1.25)
      --only-removed            Audit: only list APIs that are completely removed in target version
      --fail-on <level>         With --audit --check: fail on "deprecated" (default) or "removed" only
      --include-ecosystem       Include built-in ecosystem CRD rules (cert-manager, Istio, Traefik, ESO, Kyverno)
      --config <file>           Path to .janos.yaml config/custom rules file (auto-detected if present)
      --validate-offline        Check plain YAML against bundled target schemas (-f/-d)
      --validate                Server dry-run before each changed YAML file is written (-f/-d)
      --format <format>         Output format: table (default), markdown, json, sarif, or annotations
      --output-file <file>      Write audit report directly to a file

Cluster, Helm & Kustomize Options:
      --cluster, --live         Audit running Kubernetes cluster directly via kubectl
      --cluster-scoped          With --cluster, also audit cluster-scoped kinds (CRDs, Webhooks, StorageClasses, etc.)
      --helm-releases           With --cluster, also decode Helm v3 release Secrets for original manifests
      --require-original        With --cluster --check, fail if any original manifest is unavailable
      --namespace <ns>          Namespace filter for live cluster audit (default: all namespaces)
      --kubeconfig <file>       Custom kubeconfig file path
      --chart, --helm <dir>     Scan or render Helm chart directory via 'helm template'
      --values <file>           Specify values YAML file for Helm chart rendering
  -k, --kustomize <dir>         Render and audit/migrate a Kustomize directory via kustomize/kubectl

Gateway API Options:
      --ingress-to-gateway      Translate Ingress manifests to Gateway API (HTTPRoute)
      --generate-gateway        Generate companion Gateway resource with --ingress-to-gateway
      --out <file>              Output file for generated Gateway resources (default: <source>.gateway.yaml)

Provenance & Git Options:
      --annotate, --stamp       Stamp upgraded manifests with janos.io/migrated-* metadata annotations
      --annotate-inline         Append inline comments to upgraded lines (e.g. # [janos]: migrated from ...)
      --git-blame-ignore        Create/update .git-blame-ignore-revs and configure git to preserve blame history

General & CI:
      --ignore <patterns>       Comma-separated glob ignore patterns (or use .janosignore)
      --annotations             Emit GitHub Actions workflow annotations (auto in CI)
  -q, --quiet                   Suppress non-essential output
  -v, --version                 Print version information
  -h, --help                    Print this help message
```

---

## 📋 Supported API Migrations

| Resource Kind | Deprecated / Removed Versions | Target Version | Removed In | Transformation Details |
| :--- | :--- | :--- | :---: | :--- |
| **Deployment** | `extensions/v1beta1`, `apps/v1beta1`, `apps/v1beta2` | `apps/v1` | 1.16 | Infers missing selectors from pod template labels or requests review |
| **DaemonSet** | `extensions/v1beta1`, `apps/v1beta2` | `apps/v1` | 1.16 | Infers missing selectors from pod template labels or requests review |
| **StatefulSet** | `apps/v1beta1`, `apps/v1beta2` | `apps/v1` | 1.16 | Infers missing selectors from pod template labels or requests review |
| **ReplicaSet** | `extensions/v1beta1`, `apps/v1beta1`, `apps/v1beta2` | `apps/v1` | 1.16 | Infers missing selectors from pod template labels or requests review |
| **NetworkPolicy** | `extensions/v1beta1` | `networking.k8s.io/v1` | 1.16 | API version update |
| **Role / ClusterRole** | `rbac.authorization.k8s.io/v1alpha1`, `v1beta1` | `rbac.authorization.k8s.io/v1` | 1.17 / 1.22 | Full RBAC v1 migration |
| **RoleBinding / ClusterRoleBinding** | `rbac.authorization.k8s.io/v1alpha1`, `v1beta1` | `rbac.authorization.k8s.io/v1` | 1.17 / 1.22 | Full RBAC v1 migration |
| **Ingress** | `extensions/v1beta1`, `networking.k8s.io/v1beta1` | `networking.k8s.io/v1` | 1.22 | Atomic backend validation (`serviceName`/`servicePort` → `service.name`/`port`), `spec.backend` → `defaultBackend`, smart `pathType` (`ImplementationSpecific` for regex/`use-regex`, else `Prefix`) |
| **IngressClass** | `networking.k8s.io/v1beta1` | `networking.k8s.io/v1` | 1.22 | API version update |
| **CustomResourceDefinition** | `apiextensions.k8s.io/v1beta1` | `apiextensions.k8s.io/v1` | 1.22 | Moves legacy fields into `spec.versions`; requires an existing structural schema |
| **ValidatingWebhookConfiguration** | `admissionregistration.k8s.io/v1beta1` | `admissionregistration.k8s.io/v1` | 1.22 | Preserves old defaults; requires explicit `sideEffects` and `admissionReviewVersions` |
| **MutatingWebhookConfiguration** | `admissionregistration.k8s.io/v1beta1` | `admissionregistration.k8s.io/v1` | 1.22 | Preserves old defaults; requires explicit `sideEffects` and `admissionReviewVersions` |
| **StorageClass / CSIDriver / CSINode** | `storage.k8s.io/v1beta1` | `storage.k8s.io/v1` | 1.22 | API version update |
| **VolumeAttachment** | `storage.k8s.io/v1beta1` | `storage.k8s.io/v1` | 1.22 | API version update |
| **APIService** | `apiregistration.k8s.io/v1beta1` | `apiregistration.k8s.io/v1` | 1.22 | API version update |
| **PriorityClass** | `scheduling.k8s.io/v1beta1` | `scheduling.k8s.io/v1` | 1.22 | API version update |
| **Lease** | `coordination.k8s.io/v1beta1` | `coordination.k8s.io/v1` | 1.22 | API version update |
| **CertificateSigningRequest** | `certificates.k8s.io/v1beta1` | `certificates.k8s.io/v1` | 1.22 | Requires an explicit signer, request, and valid usages |
| **TokenReview / SubjectAccessReview** | `authentication/authorization.k8s.io/v1beta1` | `authentication/authorization.k8s.io/v1` | 1.22 | Full v1 authorization review migration |
| **CronJob** | `batch/v1beta1` | `batch/v1` | 1.25 | Batch v1 migration |
| **PodDisruptionBudget** | `policy/v1beta1` | `policy/v1` | 1.25 | Blocks empty `spec.selector: {}` (semantic change from 0 pods to all pods) for manual review |
| **EndpointSlice** | `discovery.k8s.io/v1beta1` | `discovery.k8s.io/v1` | 1.25 | Migrates `endpoints[].topology` hostname/zone to `nodeName`/`zone`; flags unknown topology keys |
| **Event** | `events.k8s.io/v1beta1` | `events.k8s.io/v1` | 1.25 | Validates `type` (`Normal`/`Warning`) and required `v1` fields when legacy `deprecated*` fields exist |
| **RuntimeClass** | `node.k8s.io/v1beta1` | `node.k8s.io/v1` | 1.25 | Node v1 migration |
| **HorizontalPodAutoscaler** | `autoscaling/v2beta1`, `v2beta2` | `autoscaling/v2` | 1.25 / 1.26 | Converts supported metric sources (including `v2beta1` `Object` `averageValue`) and checks target values |
| **CSIStorageCapacity** | `storage.k8s.io/v1beta1` | `storage.k8s.io/v1` | 1.27 | Storage v1 migration |
| **FlowSchema / PriorityLevelConfig** | `flowcontrol.apiserver.k8s.io/v1beta1..3` | `flowcontrol.apiserver.k8s.io/v1` | 1.26–1.32 | Renames `spec.limited.assuredConcurrencyShares` → `nominalConcurrencyShares` |
| **SelfSubjectReview** | `authentication.k8s.io/v1alpha1`, `v1beta1` | `authentication.k8s.io/v1` | 1.28 / 1.33 | Authentication v1 migration |
| **ValidatingAdmissionPolicy / Binding** | `admissionregistration.k8s.io/v1alpha1`, `v1beta1` | `admissionregistration.k8s.io/v1` | 1.30 / 1.34 | Admission policy v1 migration |
| **VolumeAttributesClass** | `storage.k8s.io/v1alpha1`, `v1beta1` | `storage.k8s.io/v1` | 1.34 / 1.37 | Storage v1 migration |
| **Gateway / GatewayClass / HTTPRoute / GRPCRoute** | `gateway.networking.k8s.io/v1alpha2`, `v1beta1` | `gateway.networking.k8s.io/v1` | Heuristic | Check installed Gateway CRDs. GRPCRoute covers v1alpha2 only. |
| **ResourceClaim / ResourceClaimTemplate / DeviceClass / ResourceSlice** | `resource.k8s.io/v1alpha3`, `v1beta1`, `v1beta2` | `resource.k8s.io/v1` | 1.34 / 1.38 / 1.39 | DeviceClass version update. Claims, templates and slices require manual review. |
| **PodSecurityPolicy** | `extensions/v1beta1`, `policy/v1beta1` | Manual migration | 1.25 | Left unchanged; `--check` fails and points to Pod Security Admission |

The schema checks above cover known breaking migration requirements; they do not replace validation against the target Kubernetes API server (for example, `kubectl apply --dry-run=server`). See [ROADMAP.md](ROADMAP.md) for upcoming validation work.

---

## 🧪 Development & Testing

Janos uses Node's native test runner (`node:test`) and the declared `yaml` dependency. Install dependencies first:

```sh
# Install locked dependencies and run the full test suite:
npm ci
npm test

# Run tests in watch mode:
node --test --watch
```

---

## 👤 Maintainer

Created and maintained with ❤️ by **Pablo Loschi**:
- **GitHub**: [@pgold30](https://github.com/pgold30)
- **Email**: [loschi.pablo@gmail.com](mailto:loschi.pablo@gmail.com)
- **Medium**: [@pgold30](https://medium.com/@pgold30)

## 📄 License

Apache License 2.0. See [LICENSE.md](LICENSE.md) for details.
