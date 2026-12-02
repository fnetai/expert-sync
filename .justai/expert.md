---
doc: expert-sync-expert
kind: answers-index

tags:
  - answers
  - index
  - sync
  - fnetai
  - flownet
  - github-action

audience:
  - ai-agent
  - maintainer

summary: >
  The index for expert-sync: the public copy of the composite GitHub Action that syncs a repo's
  `.justai/` folder into justai expert. It exists so that the public repos of the fnetai organization
  (Flownet) can sync themselves, because a public repo cannot use an action that lives in a private
  one. This document says what the repo is and routes the rest to the one deep document.

queries:
  - what is fnetai/expert-sync
  - what is the expert-sync repo for
  - which action does an fnetai repo use to sync into justai expert
  - why does fnetai have its own copy of the sync action
  - can a public repo use an action from a private repo
  - where does the code in expert-sync come from
---

# expert-sync

**What is it?** The composite GitHub Action that pushes a repo's `.justai/` folder into justai
expert's memory, published where the public repos of `fnetai` can reach it.

**Why a separate repo?** The action was first written in a private repo of another organization.
GitHub lets a public repo use only public actions, so the four files that make up the action were
copied here. `SOURCE` at the repo root names the commit they came from. From that point the code is
`fnetai`'s own and may differ from the original where `fnetai` needs it to.

**Who may use it?** Anyone can read the code; that is what public means. Using it to write into
justai expert takes a key, and the key `fnetai` holds is accepted only for repos whose owner is
`fnetai`. The lock is the key, not the visibility of this repo.

## The deep document

- [How an fnetai repo syncs itself into justai expert](expert/how-an-fnetai-repo-syncs-itself-into-justai-expert.md):
  the files a repo adds, the workflow, what the scoped key can and cannot do, and how each failure
  shows up in a run.
