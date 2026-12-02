# expert-sync

The composite GitHub Action that syncs a repo's own documents into **justai expert**, the memory
that agents ask when they work on Flownet and on the justai ecosystem.

A repo declares what it wants known in a `.justai/` folder, and this action pushes it on every
commit to `main`. Nobody uploads anything by hand, so what expert knows about a repo is what the
repo says about itself today.

## Use it in an fnetai repo

1. Add a `.justai/` folder: `expert.yml` (what to sync), `expert.md` (the index), and at least one
   document in `expert/` whose YAML frontmatter carries a `queries:` list.
2. Add `.github/workflows/expert.yml`:

```yaml
name: expert
on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: fnetai/expert-sync/.github/actions/sync@main
        with:
          api-key: ${{ secrets.EXPERT_API_KEY }}
```

`EXPERT_API_KEY` is an organization secret of `fnetai`. It is a scoped key: it can sync the
documents of `fnetai` repos and nothing else. See
[`.justai/expert/how-an-fnetai-repo-syncs-itself-into-justai-expert.md`](.justai/expert/how-an-fnetai-repo-syncs-itself-into-justai-expert.md)
for what that means and for what each failure looks like.

## Where this code comes from

The files under `.github/actions/sync/` and `src/` started as a byte-for-byte copy of the same paths
in the private repo where the sync was first written. [`SOURCE`](SOURCE) names the commit they were
copied from.

This repo is `fnetai`'s own from that point on. What `fnetai` needs differently is changed here, and
nothing copies over it. `SOURCE` stays as the record of the starting point, so a later comparison
with the original can tell what was changed on purpose.

## What differs from the original

- **The default dataset is `flownet`**, not `justai` (`src/sync.js`). Documents of `fnetai` repos live
  in their own dataset, and the key these repos hold is accepted only there.

## License

[MIT](LICENSE)

## Tests

```bash
node --test src/sync.test.mjs
```
