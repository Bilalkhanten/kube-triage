# Changesets

Every user-visible change to a published package ships with a changeset:

```sh
pnpm changeset
```

Pick the packages and the bump, write one sentence for the changelog, and commit the generated
file. Releases are cut by the `Release` workflow (see `docs/RELEASING.md`).
