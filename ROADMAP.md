# Janos roadmap

## Evidence for upgrade rules

Check upstream lifecycle methods when changing removal thresholds. The current beta rules for [SelfSubjectReview](https://github.com/kubernetes/api/blob/v0.35.0/authentication/v1beta1/zz_generated.prerelease-lifecycle.go), [VolumeAttributesClass](https://github.com/kubernetes/api/blob/v0.36.0/storage/v1beta1/zz_generated.prerelease-lifecycle.go), [DRA beta 1](https://github.com/kubernetes/api/blob/v0.36.0/resource/v1beta1/zz_generated.prerelease-lifecycle.go) and [DRA beta 2](https://github.com/kubernetes/api/blob/v0.36.0/resource/v1beta2/zz_generated.prerelease-lifecycle.go) use those published schedules. Future releases can revise them. A removal date alone does not establish schema compatibility.

## Position

Janos should be the tool for teams that own source manifests and want one reviewable workflow: audit the repository, preview a diff, apply supported changes, and enforce the result in CI. Its useful distinction is editing those manifests while keeping comments on unchanged YAML nodes and gating work to a target Kubernetes version. Trust depends on leaving ambiguous resources unchanged and explaining why.

Pluto and Kube No Trouble have specialized collectors for Helm release history and server-side storage. Janos reads `kubectl apply`'s last-applied manifest across its cluster resource set, can decode deployed Helm v3 release Secrets via `--cluster --helm-releases`, and reports source coverage counts. The Gateway API project's ingress2gateway has provider and emitter support that Janos does not. Janos should integrate with or clearly hand off to these tools where they offer deeper coverage.

## Next priorities

1. **Validate the upgrade workflow on real repositories.** The upgrade Action validates edited resources and flags schema errors in identical unchanged resources. The [field suite](scripts/check-real-manifests.js) exercises five pinned repositories. Offline schemas cover Kubernetes 1.34–1.36. The [live matrix](.github/workflows/live.yml) checks admission, rejection and rollout with three kind versions. Next, measure false positives on a wider fixture corpus and add explicit support for local CRD schemas.
2. **Independent component versions.** Follow [Pluto’s component targets](https://pluto.docs.fairwinds.com/advanced/). Separate installed Gateway and operator versions from the Kubernetes target. Until then, CRD thresholds can produce false positives.
3. **Broader cluster evidence.** Janos now decodes deployed Helm v3 release Secrets (`--cluster --helm-releases`) and queries expanded resource kinds in addition to `kubectl.kubernetes.io/last-applied-configuration` annotations. Next: support dynamic API discovery (`kubectl api-resources`) and Helm v2/ConfigMap storage backends where needed.
4. **GitOps inputs and Gateway depth.** First-class Kustomize (`--kustomize` / `-k`), rendered Helm (`--chart`), and SARIF 2.1.0 (`--format sarif`) reporting are now supported. Gateway conversion isolates multi-host `HTTPRoute`s, generates per-host TLS listeners, parses `permanent-redirect` URLs, and warns on untranslatable annotations. Continue keeping a clear handoff to ingress2gateway for provider-specific behavior.
5. **Adoption proof.** [`@pgold30/janos@2.4.0`](https://www.npmjs.com/package/@pgold30/janos) is published; npm rejected the unscoped `janos` name as too similar to an existing package. A fresh `npm exec` installation, the tagged pre-commit hooks, GitHub CI, and the tagged container build passed. Extend the [fixture gallery](examples/README.md) with stable JSON examples of partial audits and existing schema warnings. Pin action dependencies and keep the [release process](RELEASING.md) current.

## What would persuade users

- A five-minute example with real legacy manifests: audit, dry-run diff, migration, and `--check` in CI.
- A published support matrix distinguishing automatic conversion, manual review, and audit-only detection for each API version and Kubernetes target.
- Tests showing that comments outside changed YAML nodes survive, unsupported fields are not silently discarded, and ambiguous security settings stop automatic conversion.
- Honest comparisons: Janos edits GitOps source files; specialist tools remain preferable for live Helm history and provider-specific Gateway behavior.
