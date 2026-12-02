// queries: how does a repo sync itself into justai expert · why a composite action instead of a reusable workflow ·
// my repo synced green but expert knows nothing new · where does .justai/expert.yml live
//
// Entry point for the composite action. Reads the repo's declaration, takes the connection from
// the environment, and hands both to the same sync the CLI uses — no second implementation.
//
// Config is loaded with @fnet/config, not a bare YAML parse. It costs one more dependency and
// buys two things: `optional` (a repo with nothing to declare is not a failure), and @fnet/yaml
// underneath — so a persona's .expert.yml can use the same getters as every other config in this
// ecosystem, e.g. `persona: g::file://./persona.yml#/persona` instead of naming itself twice.
// A second config dialect is a worse price than a second dependency.
import path from 'node:path';
import loadConfig from '@fnet/config';
import sync from '../../../src/sync.js';
import { parse as parseYaml } from 'yaml';
import { checkContract } from '../../../src/contract.js';

// `.justai/expert.yml` is the home. `.expert.yml` at the root is where it used to live.
//
// Both are read, deliberately, because a migration that lands in one commit across 25 repos does not
// exist. The action ships before the repos move, so for a while both are true — and the day this
// action stops reading the old path is the day every unmigrated repo silently stops syncing. So the
// old path warns loudly instead: a warning nobody reads is still better than a green run that
// quietly forgot a persona.
const CANDIDATES = process.env.EXPERT_CONFIG
  ? [process.env.EXPERT_CONFIG]
  : ['.justai/expert.yml', '.expert.yml'];

let loaded = null;
let configFile = null;
for (const candidate of CANDIDATES) {
  loaded = await loadConfig({ file: candidate, optional: true, transferEnv: false });
  if (loaded) { configFile = candidate; break; }
}

if (!loaded) {
  // THIS FAILS. It used to exit 0 with a friendly line, on the reasoning that most repos have
  // nothing to say to expert and failing their build would make opting in feel like a hazard.
  //
  // That reasoning died twice. First the golden rule: no repo without an expert.md, met 25/25 — a
  // repo with no declaration is not opting out, it is broken. Then, on 2026-07-17, it cost the whole
  // ecosystem: the .justai/ migration shipped with `config-file` still defaulting to `.expert.yml`,
  // so the candidate search never ran, the old path was always used, the file was gone — and every
  // one of 25 repos logged this exact line and exited 0. Twenty-five green checkmarks over a corpus
  // that had quietly stopped receiving anything.
  //
  // Nobody reaches this line by accident: a workflow had to name this action. Choosing to sync and
  // having nothing to sync is a contradiction, and a contradiction should be loud.
  console.error(
    `::error title=justai expert::No declaration found (looked for ${CANDIDATES.join(', ')}).\n` +
      'This repo called the sync action, so it means to sync — finding nothing is a fault, not a\n' +
      'preference. Every repo owes a .justai/expert.yml (how-to/05). If this repo truly has nothing\n' +
      'to share, remove the workflow rather than let it pass green over an empty corpus.',
  );
  process.exit(1);
}

if (configFile === '.expert.yml') {
  console.log(
    '::warning title=justai expert::.expert.yml is the old home. Move it to .justai/expert.yml — ' +
      'the folder that holds what the ecosystem requires, separate from what this persona is. ' +
      'Nothing else needs to change; the tool anchors to the repo root either way.',
  );
}

const result = await sync({
  config: loaded.data,
  configFile: loaded.file, // absolute — sync anchors the repo root to it, never to cwd
  url: process.env.EXPERT_URL,
  apiKey: process.env.EXPERT_API_KEY,
  repo: process.env.GITHUB_REPOSITORY,
  limit: Number(process.env.EXPERT_LIMIT || 0),
});

// Surface it in the run summary, so someone scanning green checkmarks can still see what moved.
console.log(`::notice title=justai expert::${result.written} written · ${result.deleted} removed · ${result.repo}`);

// A declaration the sync could not read as written. YELLOW, not red — the founder's call, 2026-10-12:
// the repos are repaired as each one comes up, and the action must not fail over it meanwhile. Each
// entry carries the line that would sync what it names; see validateSources in src/sync.js.
for (const w of result.warnings ?? []) {
  console.log(`::warning title=justai expert · .justai/expert.yml::${w}`);
}

// THE CONTRACT — .justai/expert/the-contract-every-repo-signs.md, measured by src/contract.js after the
// sync, so a breach never costs the corpus a document it could have stored.
//
// YELLOW while the fleet is repaired: the founder's ruling of 2026-10-12 (repos are repaired as each one
// comes up; the action must not fail over it meanwhile). CONTRACT_IS_RED flips every breach to an error
// once the fleet measures zero — a breach that stays yellow forever is a breach nobody reads.
const CONTRACT_IS_RED = false;
const declDir = path.dirname(loaded.file);
const repoRoot = path.basename(declDir) === '.justai' ? path.dirname(declDir) : declDir;
const breaches = checkContract(repoRoot, process.env.GITHUB_REPOSITORY, parseYaml);
for (const b of breaches) {
  console.log(`::${CONTRACT_IS_RED ? 'error' : 'warning'} title=justai expert · contract::${b}`);
}

// A document the service refused is a fault and the run has to end red. It ends red HERE, though, rather than
// at the document itself: sync now attempts each one independently, so by this point everything that could be
// stored has been. Each failure gets its own annotation, with the byte count, because when this fires the
// question is almost always "how big was it".
if (result.failed?.length) {
  for (const f of result.failed) {
    console.error(
      `::error title=justai expert::${f.title} was not stored (${f.bytes} bytes).\n${f.message}\n` +
        'The rest of the corpus synced. Fix or narrow this document and push again — until then, memory for\n' +
        'this repo is missing it while answering as if the repo were complete.',
    );
  }
  process.exit(1);
}

if (CONTRACT_IS_RED && breaches.length) process.exit(1);
