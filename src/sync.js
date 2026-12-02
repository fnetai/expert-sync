import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// queries: sync still 504s even with retries · fleet re-sync fails on the biggest repos · how long
// should a sync wait · retry backoff too short
//
// FIVE TRIES, FIRST WAIT FIVE SECONDS — roughly 5 + 15 + 45 + 135, about three and a half minutes.
//
// The first version waited 1 + 2 + 4, and on a chunker version bump that rewrites all twenty-five
// repos it failed five of them. The logs showed all three retries firing and all three collecting the
// same `504 upstream request timeout`: the whole retry budget was spent inside a storm that lasts
// minutes. Ten seconds of patience against a two-minute queue is not a retry, it is a formality.
//
// It is congestion rather than document size — each of those five synced cleanly when run alone. The
// same repos lose every time because they are the largest, so their requests are the ones still in
// flight when the gateway loses patience.
//
// The waits belong on the same scale as embedding.service.ts's, and for the same stated reason: a
// shared machine has busy moments, nobody is watching a CI sync, and half a synced repo is worse than
// a slow one. Slow is fine here. Silence is not.
const API_ATTEMPTS = 5;
const API_BACKOFF_MS = 5000;

/**
 * Sync a repo's documents into justai expert's memory.
 *
 * Stateless by construction. netcapital's sync keeps a state.json of path → {hash, documentId}
 * and diffs against it; that works because one person runs it from one machine that keeps the
 * file. Ours runs in a persona repo's GitHub Action, on a runner born and destroyed inside a
 * single push — there is nowhere to keep state, and without it every document looks new on
 * every run.
 *
 * So we keep none. The server already stores each document's hash in its payload; the listing
 * IS the state. And because a document's id is derived from (repo, title) rather than randomly
 * generated, re-adding one replaces it instead of cloning it. Losing our place costs a
 * re-embed, never a duplicate.
 *
 * Scope: everything is addressed under /repos/:repo/. This process cannot see, touch, or delete
 * another repo's documents even if it tries to.
 */
export default async ({ config, configFile, url, apiKey, repo, limit = 0 }) => {
  const sync = new ExpertSync({ config, configFile, url, apiKey, repo, limit });
  return sync.run();
};

export class ExpertSync {
  constructor({ config, configFile, url, apiKey, repo, limit }) {
    // Connection comes from the caller (CI env), declaration from the config file. A persona
    // repo declares WHAT to share; it is never told, and never has to hold, WHERE to send it.
    this.baseUrl = (url || config.memory?.url || '').replace(/\/+$/, '');
    this.apiKey = apiKey || config.memory?.apiKey;
    // FNETAI'S OWN DEFAULT, and the first place this copy differs from the original on purpose.
    //
    // The original defaults to `justai`, the private ecosystem's dataset. fnetai's repos are public,
    // and their documents live in a dataset of their own, `flownet`: the key these repos hold is
    // accepted there and nowhere else, so a default of `justai` would make every fnetai sync end in a
    // 403 until each repo remembered to say otherwise. A default nobody has to remember is the point.
    this.dataset = config.dataset || 'flownet';
    this.repo = slugify(repo || config.repo);
    this.persona = config.persona || '';

    // Anchor everything to the REPO ROOT, derived from the config file — never to process.cwd().
    //
    // cwd is not where you think it is. Under `frun sync::dev` fnet runs the built CLI from
    // .workspace, so a config saying `root: ../qr` silently resolved to the wrong place and the
    // sync reported "0 local files" — a clean, green, entirely empty run. In CI it would have
    // been worse: a passing build that quietly synced nothing, and memory would just be missing
    // a persona with nobody the wiser.
    //
    // This used to say "the config file sits at the root of the repo, so its directory IS the
    // root". That stopped being true on 2026-07-17: the declaration moved into `.justai/`, the
    // folder holding everything the ecosystem requires and nothing the persona is. Anchoring to the
    // config's own directory would now make `dir: src` mean `.justai/src` — matching nothing, and
    // reporting the same clean green empty run this paragraph was written about, one level deeper.
    //
    // `.justai` is a marker, so the repo never has to carry a `root: ..` incantation to undo a
    // convention the tool already knows.
    const dir = configFile ? path.dirname(path.resolve(configFile)) : process.cwd();
    const anchor = path.basename(dir) === '.justai' ? path.dirname(dir) : dir;
    this.root = config.root ? path.resolve(anchor, config.root) : anchor;

    // queries: does .justai need to be declared to sync · my repo synced green but expert knows nothing new ·
    // dir src resolves to .justai/src · why is expert.yml excluded from its own sync
    //
    // `.justai/` IS the contract (how-to/05), so everything in it is knowledge BY DEFINITION and
    // none of it is declared. A repo cannot forget to share its own contract.
    //
    // This is not a convenience — it closes a trap I fell into within the hour of writing the
    // standard. qr's patterns were exact filenames (`expert.md`), so four new documents in
    // `.justai/expert/` matched NOTHING and would have synced nowhere. The run would have been
    // green, reported "1 written", and said not a word about the four files it never looked at.
    // The declaration was the failure surface, so the declaration is gone: put a file in
    // `.justai/`, it is known. Full stop.
    //
    // What stays declared is the persona's OWN codebase — the half where a human must actually
    // decide what earns a retrieval slot, and where leaving out is the harder half (how-to/04).
    // `expert.yml` is EXCLUDED: it is this sync's own configuration — a fact about the corpus, not
    // about the persona — and how-to/04+05 carry that knowledge once, deliberately.
    //
    // Measured 2026-07-18, and it was my own regression: with `**/*`, the declaration won rank 1 on
    // two of ten eval questions. For "what is whatismyip written in?" the winning chunk was the
    // FILE HEADER — "What whatismyip tells justai expert about itself…" — near-identical in 25
    // repos. That is the persona.yml boilerplate problem from the day before, reintroduced by me in
    // a different file. Twenty-five copies of a preamble compete with twenty-five real answers.
    const checked = validateSources(config.sources);
    this.sourceProblems = checked.problems;
    this.sources = [
      { dir: '.justai', patterns: ['**/*'], exclude: ['expert.yml'] },
      ...checked.sources,
    ];
    // 0 = no limit. netcapital defaults to 10 because a human runs it and watches; CI wants the
    // whole repo in one pass, or the corpus never matches the commit that pushed it.
    this.limit = limit || 0;

    if (!this.baseUrl) throw new Error('memory.url is required');
    if (!this.repo) throw new Error('repo is required — it is the scope every document is filed under');
  }

  // ── API ────────────────────────────────────────────────────────────────────

  // queries: sync failed with 504 · stream timeout on document upload · expert sync flaky when many
  // repos push at once · does a failed sync leave the corpus stale · retry
  //
  // A SYNC THAT FAILS HALFWAY IS WORSE THAN ONE THAT NEVER RAN, because the corpus is left half-new
  // and nothing about a red run in one repo tells anyone that the answers about it are now stale.
  //
  // On 2026-07-18 the whole fleet re-synced at once after a chunker version bump. Three of twenty-
  // five died on `504 Gateway Timeout: stream timeout` — the service was simply busy embedding
  // everyone else's chunks. Nothing was wrong with those three repos; they just took their turn at
  // the wrong moment.
  //
  // Retrying is safe because a document's id is derived from its title, so writing it twice is one
  // upsert, not two documents. That also covers the nastiest case: a 504 where the work actually
  // landed and only the gateway gave up waiting.
  //
  // Only transient faults are retried. A 4xx is our own mistake — a bad payload, a missing key — and
  // asking again with the same request cannot make it true.
  async api(endpoint, options = {}) {
    const headers = { ...options.headers };
    if (this.apiKey) headers['x-api-key'] = this.apiKey;
    if (options.json) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.json);
    }

    const method = options.method || 'GET';
    let lastErr;

    for (let attempt = 1; attempt <= API_ATTEMPTS; attempt++) {
      let res;
      try {
        res = await fetch(`${this.baseUrl}${endpoint}`, { method, headers, body: options.body });
      } catch (err) {
        // The connection itself never completed — no status to reason about, so treat it as transient.
        lastErr = new Error(`${method} ${endpoint} → ${err.message}`);
        if (attempt === API_ATTEMPTS) break;
        await this.backoff(attempt, endpoint, err.message);
        continue;
      }

      if (res.ok) return res.json();

      const text = await res.text().catch(() => '');
      lastErr = new Error(`${method} ${endpoint} → ${res.status} ${res.statusText} ${text}`);

      const transient = res.status === 429 || res.status >= 500;
      if (!transient || attempt === API_ATTEMPTS) break;
      await this.backoff(attempt, endpoint, `${res.status} ${res.statusText}`);
    }

    throw lastErr;
  }

  // Exponential, with jitter so that a fleet-wide sync does not line every repo up to retry on the
  // same beat — which is what produced the timeout in the first place.
  async backoff(attempt, endpoint, why) {
    const ms = API_BACKOFF_MS * 2 ** (attempt - 1) * (1 + Math.random());
    console.log(`   ⏳ ${endpoint} — ${why}; retrying in ${(ms / 1000).toFixed(1)}s (${attempt}/${API_ATTEMPTS - 1})`);
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  scoped(suffix = '') {
    const d = encodeURIComponent(this.dataset);
    const r = encodeURIComponent(this.repo);
    return `/api/v1/datasets/${d}/repos/${r}/documents${suffix}`;
  }

  // ── Run ────────────────────────────────────────────────────────────────────

  async run() {
    console.log('🧠 justai expert sync');
    console.log(`   repo:    ${this.repo}${this.persona ? ` (persona: ${this.persona})` : ''}`);
    console.log(`   dataset: ${this.dataset}`);
    console.log(`   memory:  ${this.baseUrl}`);

    await this.ensureDataset();

    for (const problem of this.sourceProblems) console.warn(`⚠️  ${problem}`);
    const local = this.scanLocalFiles();
    console.log(`📄 ${local.length} local files`);

    // The state — read from the server rather than remembered.
    const remote = await this.api(this.scoped());
    console.log(`☁️  ${remote.length} documents already in memory for this repo`);

    const remoteByTitle = new Map(remote.map((d) => [d.title, d]));
    const localByTitle = new Map(local.map((f) => [f.title, f]));

    const added = local.filter((f) => !remoteByTitle.has(f.title));
    const modified = local.filter((f) => {
      const r = remoteByTitle.get(f.title);
      return r && r.hash !== f.hash;
    });
    const deleted = remote.filter((d) => !localByTitle.has(d.title));

    console.log(`🔍 ${added.length} added · ${modified.length} modified · ${deleted.length} deleted`);

    // Deletes first: a rename is a delete plus an add, and this order never leaves both names
    // live at once.
    for (const doc of deleted) {
      console.log(`🗑️  ${doc.title}`);
      await this.api(this.scoped(`/${doc.documentId}`), { method: 'DELETE' });
    }

    const queue = [...added, ...modified];
    const batch = this.limit > 0 ? queue.slice(0, this.limit) : queue;
    const skipped = queue.length - batch.length;

    // One document per request, and a rejected one used to end the run where it stood — every file behind it
    // in the queue was never attempted, and the run reported nothing but a stack trace. qr showed what that
    // costs: a single oversized component failed with a 413, and because it sat in the queue the whole repo's
    // corpus stopped moving with it, for eighteen hours, silently.
    //
    // So each document is now attempted on its own. The run still ends red — a document that cannot be stored
    // is a fault, not a preference — but it ends red AFTER everything that could land has landed, and it names
    // what failed and how big it was, because size is the first thing anyone will want to know.
    const written = [];
    const failed = [];
    for (const file of batch) {
      try {
        const result = await this.api(this.scoped(), {
          method: 'POST',
          json: {
            title: file.title,
            text: file.content,
            persona: this.persona || undefined,
            metadata: { hash: file.hash, lastModified: file.lastModified },
          },
        });
        written.push(file.title);
        console.log(`📤 ${file.title} (${result.chunksCount} chunks)`);
      } catch (err) {
        const bytes = Buffer.byteLength(file.content, 'utf8');
        failed.push({ title: file.title, bytes, message: err.message });
        console.error(`❌ ${file.title} (${bytes} bytes) — ${err.message}`);
      }
    }

    if (skipped > 0) console.log(`⏸️  ${skipped} skipped by --limit; run again`);
    console.log(
      `${failed.length ? '⚠️ ' : '✅'} ${written.length} written, ${deleted.length} removed` +
        (failed.length ? `, ${failed.length} FAILED` : ''),
    );

    return {
      success: failed.length === 0,
      repo: this.repo,
      persona: this.persona || null,
      dataset: this.dataset,
      added: added.length,
      modified: modified.length,
      deleted: deleted.length,
      // what actually landed, not what was attempted — these used to be the same number only because a
      // failure made sure the line was never reached
      written: written.length,
      failed,
      // declarations this sync could not read as written — read the way they always were, and reported
      warnings: this.sourceProblems,
      skipped,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Confirm we are talking to memory at all, THEN ensure the dataset.
   *
   * The naive version — GET the dataset, and on any failure POST to create it — treats "this
   * dataset does not exist yet" and "this is not memory" as the same event. They are not, and
   * the difference showed up the first time this ran in CI: memory.justai.pro resolved before
   * the load balancer had a rule for it, so the request fell through to the console, which
   * answered 404 with an HTML page. Sync read that 404 as "no dataset" and cheerfully tried to
   * create one on a Next.js app.
   *
   * /health is unauthenticated and answers only from memory. If it does not, nothing below this
   * line is worth attempting, and saying so beats a stack trace full of someone else's markup.
   */
  async ensureDataset() {
    let health;
    try {
      health = await this.api('/health');
    } catch (err) {
      throw new Error(
        `${this.baseUrl} is not answering as justai expert's memory — check the URL before anything else.\n  ${err.message.slice(0, 200)}`,
      );
    }
    if (!health?.services?.qdrant) {
      throw new Error(`${this.baseUrl} answered /health, but not like memory does. Wrong host?`);
    }

    // How the server chunks is part of what a document IS, so it is part of the document's hash.
    //
    // Without this, a chunker fix reached only files that happened to change afterwards: the diff is
    // sha256(content), an unchanged file is not re-pushed, and it keeps its OLD chunks forever. The
    // corpus silently became a mix of chunker generations. Bumping ChunkerService.VERSION now makes
    // every file look modified, which is exactly what a re-chunk needs to be.
    //
    // Tolerates absence: an older memory that does not report a version simply keeps today's hashes
    // stable rather than re-syncing the world against `undefined`.
    this.chunkerVersion = health.chunkerVersion || '';
    if (this.chunkerVersion) console.log(`🧩 chunker ${this.chunkerVersion}`);

    try {
      await this.api(`/api/v1/datasets/${encodeURIComponent(this.dataset)}`);
      return;
    } catch (err) {
      // A LOOKUP THAT FAILED IS NOT A THING THAT IS ABSENT.
      //
      // This used to be a bare `catch { create }`, which reads every failure as "not there yet" —
      // a timeout, a 500, a rate-limit, all of them. On 2026-07-18 twenty-five repos synced at once,
      // one repo's GET did not come back, the sync concluded the dataset was missing, tried to
      // create it, and died on `409 Conflict: already exists`. One red run out of twenty-five, for
      // a corpus that was completely fine.
      //
      // So: only a 404 means absent. Anything else is a fault worth surfacing as itself, because
      // "the server is unwell" and "you have not set this up" want opposite responses from a human.
      if (!/\b404\b/.test(err.message)) throw err;
    }

    console.log(`🆕 creating dataset: ${this.dataset}`);
    try {
      await this.api('/api/v1/datasets', { method: 'POST', json: { name: this.dataset } });
    } catch (err) {
      // 409 means someone created it between our GET and our POST — concurrent syncs are the norm
      // here, not the exception. The state we wanted is the state we have, so this is success, not
      // an error. Anything else still fails.
      if (!/\b409\b/.test(err.message)) throw err;
      console.log(`   (already created concurrently — fine)`);
    }
  }

  // ── Scanning ───────────────────────────────────────────────────────────────

  scanLocalFiles() {
    const files = [];
    const seen = new Set();

    for (const source of this.sources) {
      const dir = path.resolve(this.root, source.dir ?? '.');
      if (!fs.existsSync(dir)) {
        console.warn(`⚠️  not found, skipping: ${source.dir}`);
        continue;
      }
      // `exclude` is matched on the BASENAME, like `patterns` — same vocabulary, so a reader who
      // knows one knows the other. It exists for exactly one case today: the implicit `.justai/`
      // source dropping `expert.yml` (see the constructor for why that was measured, not guessed).
      const exclude = new Set(source.exclude ?? []);
      for (const pattern of source.patterns ?? ['*.md']) {
        this.find(dir, pattern, files, seen, exclude);
      }
    }

    return files;
  }

  find(dir, pattern, files, seen, exclude = new Set()) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        this.find(full, pattern, files, seen, exclude);
        continue;
      }
      if (!entry.isFile() || exclude.has(entry.name) || !matches(entry.name, pattern)) continue;

      // The title is the path INSIDE the repo — `persona.md`, `src/pages/index.astro`.
      // netcapital titles documents relative to process.cwd(), which is why its expert cites
      // things like "../../api/src/modules/ai/…": a path that means something only from the
      // directory the sync happened to run in. A document's name should read the same to
      // everyone, so it is anchored to the repo root — the one thing every runner, every
      // checkout and every reader agrees on.
      const title = path.relative(this.root, full);
      if (seen.has(title)) continue; // overlapping patterns must not file one doc twice
      seen.add(title);

      const content = fs.readFileSync(full, 'utf8');
      files.push({
        title,
        content,
        // The chunker's version is mixed in, so a chunker bump re-syncs every file (see
        // ensureDataset). Empty when the server doesn't report one — hashes then stay as they were.
        hash: crypto
          .createHash('sha256')
          .update(this.chunkerVersion ? `${this.chunkerVersion}:${content}` : content)
          .digest('hex'),
        lastModified: fs.statSync(full).mtime.toISOString(),
      });
    }
  }
}

// Directories a repo HAS but does not consist of. Every one of these is somebody's dependency tree
// or build residue, and each carries hundreds of READMEs that would answer questions about libraries
// nobody here wrote.
//
// The Python entries were added 2026-07-18 after auditing the corpus against every repo's declared
// scope. The audit found ZERO orphans — the delete path is sound — but it surfaced this: the MCP
// repos declare `patterns: ["expert.md", "README.md"]`, and `find()` RECURSES, so `README.md` matches
// at ANY depth. On a machine with a virtualenv that is every dependency's README, and one of them
// resolved to `.venv/lib/python3.12/site-packages/caio/src/threadpool/README.md`.
//
// It has never fired: the sync workflow is checkout + action, so no CI runner has a .venv. Which is
// exactly why it is worth closing now — a trap that needs someone to run the sync locally, or one
// Python step added to a workflow, is a trap that fires on a day nobody is looking for it.
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.astro', '.next', 'coverage',
  '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', 'site-packages',
  'vendor', 'target', '.terraform', '.cache', '.turbo',
]);

/**
 * `justai-pro/qr` → `justai-pro__qr`.
 *
 * The scope is a path SEGMENT (/repos/:repo/…), so a slash would fork the route. Derived from
 * GITHUB_REPOSITORY rather than declared, because a repo that names itself can name itself
 * wrong — and the one thing this value must never do is drift from whose documents these
 * actually are.
 */
function slugify(repo) {
  return (repo || '').trim().replace(/\//g, '__');
}

// queries: my repo synced green but expert knows nothing about my code · sources as a list of paths ·
//          `- src/lib/*.ts` in expert.yml · `path:` in expert.yml · only my markdown is in expert ·
//          a source with no dir · pattern with a slash matches nothing
//
// ── A SOURCE THIS FILE CANNOT READ IS REPORTED, AND NEVER MADE WORSE ─────────────────────────────
//
// `scanLocalFiles` reads two keys, `dir` and `patterns`, and supplies a default for each. So a source
// written any other way — a bare string (`- packages/core/src/*.ts`), or `{ path: README.md }` — has
// neither key, takes both defaults, and becomes "every *.md in the repo". The run was green and
// reported what it wrote; nothing said what it never looked at.
//
// Measured 2026-10-12 across the fleet: 14 of 94 repos were syncing something other than what they
// declared. web was one of them — its comment-first sources (the toolbar, the scroll behaviour, the
// x-ray) had never been in the corpus, and "what is xray" answered with nothing about xray.
//
// A pattern with a slash in it is the same failure one level down: `matches()` compares BASENAMES,
// so `lib/*.ts` can never equal a filename and matches nothing — while `find()` already recurses, so
// `dir: src` + `*.ts` is how "every .ts under src/lib" is said.
//
// WHAT IS DONE ABOUT IT IS THE FOUNDER'S CALL (2026-10-12): the action must not fail over it — the
// repos are repaired as each one comes up. Refusing turned fourteen repos red at once. And SKIPPING
// the bad entry would be worse than either: those repos' markdown has been in the corpus under the
// old reading, and a sync that stopped reading it would DELETE it from memory, quietly.
//
// So a source this file cannot read is read EXACTLY as it always was — a shapeless entry as every
// *.md, a pattern with a folder as nothing — and every one is reported with the line that would sync
// what it names. Not one document the corpus holds today is lost, and no run is green in silence.
//
// Never translated: a bare path could be guessed into `{dir, patterns}`, but `find()` recurses where a
// shell glob does not, so the guess would sync a different set of files than the author meant.
export function validateSources(sources) {
  const problems = [];
  if (sources == null) return { sources: [], problems };
  if (!Array.isArray(sources)) {
    problems.push(`\`sources\` must be a list of { dir, patterns } — got ${typeof sources}; nothing beyond .justai/ is synced`);
    return { sources: [], problems };
  }
  const read = sources.map((s, i) => {
    const at = `sources[${i}]`;
    if (s === null || typeof s !== 'object' || Array.isArray(s)) {
      problems.push(`${at} is ${JSON.stringify(s)} — not { dir, patterns }, so it is read as every *.md in the repo (as it always was)${hint(s)}`);
      return LEGACY;
    }
    if (typeof s.dir !== 'string' || !s.dir) {
      problems.push(`${at} has no \`dir\` (${JSON.stringify(s)}) — so it is read as every *.md in the repo (as it always was)${hint(s.path)}`);
      return LEGACY;
    }
    if (s.patterns !== undefined && (!Array.isArray(s.patterns) || !s.patterns.every((p) => typeof p === 'string'))) {
      problems.push(`${at} (dir ${s.dir}): \`patterns\` must be a list of strings — read as every *.md under ${s.dir}`);
      return { ...s, patterns: undefined };
    }
    for (const p of s.patterns ?? []) {
      if (!SUPPORTED_PATTERN.test(p)) {
        problems.push(`${at} (dir ${s.dir}): pattern "${p}" matches nothing — patterns are matched on the FILE NAME, so use "*.ext", "**/*.ext", "*", or an exact name, and put the folder in \`dir\` (subfolders are searched already)${hint(path.posix.join(s.dir, p))}`);
      }
    }
    return s;
  });
  return { sources: read, problems };
}

// What a shapeless source has always meant to this file, now said on purpose rather than by default.
const LEGACY = Object.freeze({ dir: '.', patterns: ['*.md'] });

// What `matches()` can actually match: everything, an extension (at any depth or not — find()
// recurses either way), or one exact file name. Anything else is a promise the matcher cannot keep.
const SUPPORTED_PATTERN = /^(\*|\*\*\/\*|(\*\*\/)?\*\.[^/*]+|[^/*]+)$/;

// Turn the commonest mistake into the answer: `packages/core/src/*.ts` → `{ dir: packages/core/src,
// patterns: ["*.ts"] }`. Offered in the message only — see above for why it is not applied.
function hint(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const v = value.trim();
  const slash = v.lastIndexOf('/');
  const dir = slash === -1 ? '.' : v.slice(0, slash);
  const file = slash === -1 ? v : v.slice(slash + 1);
  return ` — to sync what it names, write { dir: ${dir}, patterns: ["${file}"] }`;
}

function matches(filename, pattern) {
  if (pattern === '*' || pattern === '**/*') return true;
  if (pattern.startsWith('**/*.')) return filename.endsWith(pattern.slice(4));
  if (pattern.startsWith('*.')) return filename.endsWith(pattern.slice(1));
  return filename === pattern;
}
