---
doc: expert-sync-fnetai-how-to
kind: answers

tags:
  - sync
  - fnetai
  - flownet
  - scoped-key
  - github-action
  - how-to

audience:
  - ai-agent
  - maintainer

summary: |
  How a repo in the fnetai organization puts its own documents into justai expert: a `.justai/`
  folder, one workflow that calls `fnetai/expert-sync`, and the organization secret EXPERT_API_KEY.
  Documents land in the dataset `flownet`, apart from the private ecosystem's `justai`. The secret is
  a scoped key: it can sync documents in `flownet` under repo slugs that start with `fnetai__` and
  can do nothing else, which is what makes it safe to hold in public repos. Also: how each failure
  shows up in a run, and where the code in this repo came from.

queries:
  - how does an fnetai repo sync itself into justai expert
  - how do I add a Flownet repo to justai expert
  - what do I put in the .justai folder of an fnetai repo
  - workflow for syncing an fnetai repo into expert
  - "uses: fnetai/expert-sync/.github/actions/sync@main"
  - what can the fnetai EXPERT_API_KEY do
  - is it safe to keep the expert key in a public repo
  - sync fails with 403 API key is valid but out of scope
  - sync fails with 401 in an fnetai repo
  - sync says No declaration found
  - can I edit the sync code in fnetai/expert-sync
  - where did the code in fnetai/expert-sync come from
  - is fnetai/expert-sync kept identical to the original sync action
  - what is the repo slug of an fnetai repo in justai expert
  - which dataset do fnetai repos sync into
  - why is flownet a separate dataset from justai
  - do I have to declare a dataset in an fnetai repo
---

# How an fnetai repo syncs itself into justai expert

## What the repo adds

Three things in `.justai/`, and one workflow.

| File | What it is |
| --- | --- |
| `.justai/expert.yml` | The declaration: which files of the codebase to sync beyond `.justai/` itself. `sources: []` is a valid declaration. |
| `.justai/expert.md` | The index: what the repo is, and a link to each deep document. |
| `.justai/expert/*.md` | The deep documents. At least one. |

Everything inside `.justai/` is synced without being declared, `expert.yml` itself excepted. Every
`.md` in it opens with YAML frontmatter that carries a `queries:` list: the phrases a person or an
agent would actually type when they need that document. A document without queries is stored and
never found. Quote a query that contains `: ` or `::`, or the frontmatter stops parsing.

The workflow, `.github/workflows/expert.yml`:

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

Only `push` to `main` and `workflow_dispatch`. Do not add `pull_request` or `pull_request_target`:
these repos are public, and a workflow that runs on a stranger's pull request is how a secret
leaves a repo.

## What happens in a run

The action reads the declaration, lists what the server already holds for this repo, and sends only
the difference: added and modified documents are written, documents that no longer exist in the repo
are deleted. The repo is identified by a slug built from `GITHUB_REPOSITORY`, `owner__name`, so
`fnetai/yaml` is `fnetai__yaml`. The runner supplies that value; the repo never names itself.

## Which dataset

`flownet`. A repo does not declare it: this action's default is `flownet`, so `.justai/expert.yml`
needs no `dataset:` line, and adding one that names another dataset ends the run in a 403.

Flownet's documents are kept apart from `justai`, the dataset of the private ecosystem, for three
reasons. Everything in `flownet` comes from a public repo, so the whole dataset can be offered to
anyone without a filter deciding what is safe. A leaked key cannot put a document into the private
corpus. And a question about Flownet is answered from Flownet's documents, not outranked by a
hundred unrelated repos.

## What the key can and cannot do

`EXPERT_API_KEY` is an organization secret of `fnetai`. It is not the key the rest of the ecosystem
uses. The server accepts it for exactly this:

- reading whether the dataset `flownet` exists,
- listing, writing and deleting documents in `flownet` of a repo whose slug starts with `fnetai__`.

It cannot search, cannot read or change anything in another dataset or the documents of any repo
outside `fnetai`, and cannot create or delete a dataset. If it leaks, what is exposed is the `fnetai` slice of the corpus,
and that slice is rebuilt by running these repos' syncs again after the key is rotated.

## How each failure shows up

| What the run says | What it means |
| --- | --- |
| `No declaration found` and a red run | `.justai/expert.yml` is missing. Calling the action with nothing to sync is treated as a fault. |
| `401` | The secret is empty, misspelled, or was rotated and not updated in the organization. |
| `403` and "API key is valid but out of scope" | The key is good and the repo is not one it covers: the repo is outside `fnetai`, or the declaration names a `dataset` other than `flownet`. |
| Yellow warnings about `expert.md` or `queries:` | The contract: a missing index, no deep document, or a document without a queries list. The run stays green, and the document it names will not be found by a search. |
| "is not answering as justai expert's memory" | The URL is wrong or the service is down. Nothing was written. |

A green run proves that documents were sent. Whether expert knows the repo is proved only by asking
it a real question and seeing the repo in the answer.

## Where the code came from, and who changes it

`.github/actions/sync/` and `src/` started as a copy of the sync written in a private repo of another
organization. `SOURCE` records the commit the copy was taken from.

The copy is not kept identical. `fnetai` is a different organization with public repos, and what it
needs differently is changed here, in this repo. Nothing overwrites those changes. A fix that matters
to both sides is made on both sides, and `SOURCE` is how a later comparison tells a deliberate
difference from a forgotten one.
