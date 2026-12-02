// queries: does the sync check the .justai contract · which repos are missing expert.md · why does the
//          sync warn about my expert documents · queries line in the body does not count · contract gate
//
// THE CONTRACT, CHECKED WHERE IT CANNOT BE SKIPPED.
//
// Every repo syncs through this action, so this is the one place that sees every repo on every push.
// The shape it checks is written down in `.justai/expert/the-contract-every-repo-signs.md`; this file
// only measures it. It was added 2026-10-24, when the fleet measured 33 of 118 repos in contract and 55
// of 424 expert documents reaching the chunker with no queries at all — every one of them green.
//
// THE PARSE IS THE CHUNKER'S, ON PURPOSE. memory/src/documents/chunker.service.ts reads frontmatter with
// the same `yaml` package and the same fence pattern. A second, friendlier reading here would pass a
// document the chunker then indexes with no doors — the exact silent failure this exists to name.
//
// The parser is PASSED IN, not imported. The action installs its packages under its own folder
// (.github/actions/sync/node_modules), and Node resolves a bare import from the importing FILE's folder
// upward — from src/ it would never reach that folder, and the gate would crash on every runner. run.mjs
// sits beside node_modules, imports `yaml`, and hands it over.
import fs from 'node:fs';
import path from 'node:path';

const FENCE = /^---\s*\n([\s\S]*?)\n---\s*\n/;

// The template's own instructions to the author, left in a persona.md that was never finished. Their
// sentences are identical in every such file, so they outrank real answers in any query near them.
// Two markers, because a persona can fill every section and still keep the template's opening comment —
// cim-location did, and checking only the section stub let it through (found 2026-10-24).
//
// The section comments count too. They sit inside a heading's chunk, so a short section is chunked as its
// heading plus the template's sentence — and that chunk, near-identical in twelve repos, was measured
// ranking into unrelated queries across the corpus ("location — Features > Objectively what it DOES…").
const TEMPLATE_STUBS = [
  'What happens in the first second, in the order a person experiences it',
  'Delete this comment when the document is real',
  'Objectively what it DOES, no marketing',
  'The section that keeps the money honest',
];

// Does this document reach the chunker with doors? Returns a problem string, or null.
export function queriesProblem(text, parseYaml) {
  const m = text.match(FENCE);
  if (!m) return 'no YAML frontmatter, so its queries (if any) are body text the chunker never reads';
  let fm;
  try {
    fm = parseYaml(m[1]);
  } catch (e) {
    return `frontmatter does not parse as YAML (${String(e.message).split('\n')[0]})`;
  }
  const q = fm?.queries;
  if (q == null) return 'frontmatter has no `queries:`';
  if (!Array.isArray(q) || !q.some((x) => typeof x === 'string' && x.trim())) return '`queries:` is not a list of strings';
  return null;
}

function mdFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return mdFiles(p);
    return e.name.endsWith('.md') ? [p] : [];
  });
}

// root = the repo root. repo = "owner/name" from the runner. parseYaml = the `yaml` package's parse.
// Returns a list of breaches, each one a sentence that names the file and what would fix it.
export function checkContract(root, repo, parseYaml) {
  const j = path.join(root, '.justai');
  const out = [];
  const rel = (p) => path.relative(root, p);

  const index = path.join(j, 'expert.md');
  if (!fs.existsSync(index)) out.push('.justai/expert.md is missing — no repo without an expert.md; it is the index to .justai/expert/');

  const deep = mdFiles(path.join(j, 'expert'));
  if (!deep.length) out.push('.justai/expert/ has no document — expert.md is an index, and even one query lives in a file in expert/');

  for (const f of [index, ...deep].filter((p) => fs.existsSync(p))) {
    const problem = queriesProblem(fs.readFileSync(f, 'utf8'), parseYaml);
    if (problem) out.push(`${rel(f)}: ${problem} — open it with --- frontmatter carrying queries: as a list`);
  }

  // A persona is a repo with a manifest. Its self-portrait is part of the contract, and an unwritten one
  // is worse than none: the template's instructions compete with every real answer.
  if (fs.existsSync(path.join(j, 'persona.yml'))) {
    const pm = path.join(j, 'persona.md');
    if (!fs.existsSync(pm)) out.push('.justai/persona.md is missing — a persona owes its self-portrait (doctrine 14)');
    // The four canaries ARE the template's output, instructions included; they prove the template, not a
    // persona — templates/.github/workflows/canary.yml regenerates exactly these. NOT every tpl-*: tpl-sunshine
    // was generated once and then hand-built into the game–shell protocol's reference, so it owes a real
    // portrait like any persona (an earlier `tpl-*` rule let its untouched template text through).
    else if (!/\/tpl-(atlas|luna|cim-app|cim-game)$/.test(repo) && TEMPLATE_STUBS.some((s) => fs.readFileSync(pm, 'utf8').includes(s))) {
      out.push(".justai/persona.md still carries the template's instruction text — write the section for this persona");
    }
  }
  return out;
}
