# Releasing

Packages published to npm: `@kube-triage/core`, `connectors`, `cli`, `mcp-server`, `otel` and `api`. The
dashboard (`@kube-triage/web`) is private and is shipped as an image.

## Day to day

Run `pnpm changeset` with every user-visible change, pick the packages and the bump, and commit
the generated file in `.changeset/`.

## Cutting a release

1. On a branch, run `pnpm changeset version`. It bumps versions, updates changelogs and removes the
   consumed changesets. Review and merge to `main`.
2. Run the **Release** workflow from `main` with `publish` ticked. It builds, dry-runs every
   package, then publishes in the `npm-release` environment with `pnpm changeset publish` (only
   versions not already on npm are published) and npm provenance.

## One-time set-up (repository owner)

- Create the `npm-release` environment with a required reviewer.
- Add an npm automation token, scoped to the `@kube-triage` packages, as the environment secret
  `NPM_TOKEN`. The token is only visible to the publish step.
- Create the `@kube-triage` scope on npm.

## Status

The dry-run job (`pnpm publish --dry-run` for every public package) runs on every push and pull
request and has passed in CI for the five packages that existed then (`otel` is new and unverified by a CI run); each tarball holds `dist/` (plus `migrations/`
for the API), `package.json`, `LICENSE` and `README.md`. The publish job has never run: no token or environment exists yet, so nothing has been
published and provenance has not been verified on the registry.
