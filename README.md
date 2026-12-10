<p align="center"><img src="assets/wikipoke-light.webp" alt="wikipoke" width="520"></p>

# Wikipoke

English · [Español](README.es.md)

<p align="center"><b>A code wiki your agent writes, keeps true to the code,<br>
and grows from the questions you ask it.</b></p>

```sh
npm install -D wikipoke    # or: pnpm add -D wikipoke
```

Wikipoke has your coding agent write a wiki of your repository: the map, the flows that cross
files, the decisions and why they were taken, with every claim pointing at a line of code. When the
code changes, it tells you which pages went stale and which citations moved, and the agent brings
them back in line. Ask how something works and the agent reads a page instead of exploring the
repository. When the page holds the answer, that is fewer tokens and the same answer every time;
when it does not, the agent pays for the wiki and the code, and offers to file what it found so the
next person does not ([measured on three repositories](#does-it-save-tokens)).

*A session in OpenCode, cut down to 47 seconds: the agent runs `wikipoke init` and adds its hook,
seeds the wiki with the `wikipoke-ingest` skill (six minutes: 20 pages, uncovered code files down
from 43 to 1), and answers a question about the code citing the lines and the pages that cover it.*

https://github.com/user-attachments/assets/05c7f03d-da40-41a2-8e53-c66d0dce32b7

*Thirty seconds in `wikipoke atlas`, on the wiki this repository keeps of itself: the page list, the graph, a page with its sources, the filter.*

https://github.com/user-attachments/assets/d72063c0-20ba-4632-83ca-31e9e391ba59

A code wiki that agents maintain. Three skills write it; one small CLI sets it up, checks it and
shows it, and never writes a page.

<p align="center"><img src="assets/how-it-works.svg" width="420" alt="How wikipoke works in six steps: wikipoke init installs the skills and hooks; /wikipoke-ingest seeds the wiki with pages that cite path:line; a hook says when the code has moved past the wiki; /wikipoke-ingest reconciles only the pages whose code changed; /wikipoke-query answers from the wiki and offers to file what is missing; wikipoke atlas shows it in a browser. Steps three to five repeat on every change. The skills write; the CLI only measures."></p>

```mermaid
flowchart LR
    person(["person"]) -- "/wikipoke-ingest<br/>query · lint" --> agent["agent<br/>follows the skill"]
    code[("your code")] -- reads --> agent
    agent -- writes pages --> wiki[("wiki/")]
    subgraph cli ["wikipoke, the CLI: reads, never writes a page"]
        check["check<br/>drift · coverage · lint"]
        atlas["atlas<br/>browser or static site"]
    end
    wiki --> check
    wiki --> atlas
    hooks["optional hooks<br/>after a commit · at session start"] -- run --> check
    check -. "the wiki is 3 commits behind" .-> person
```

- **The skills govern.** A person launches `wikipoke-ingest`, `wikipoke-query` or `wikipoke-lint`;
  the agent follows the skill and writes Markdown pages directly under `wiki/`. The rules live in
  `wiki/CONVENTIONS.md`, which the project owns and edits.
- **The CLI only measures and shows.** `wikipoke check` is deterministic, reads git and the pages,
  and reports; `wikipoke atlas` puts the same pages in a browser. Neither has a publish step, a
  lock, a staging area or a plan to follow.
- **Coverage is debt, not failure.** Code no page covers is listed so the next pass knows where to
  go. A plain `check` fails only when the wiki is broken: a missing field, a dead source, a broken
  link.

## What it is for

A memory of your codebase that stays true, and answers what has been asked before cheaply and the
same way every time. Fewer tokens are a consequence of that, on the questions the wiki already
covers; they are not a promise for every question ([the numbers](#does-it-save-tokens)).

What it gives you that the code and a search do not:

- **What the code does not say.** Why something is built the way it is, the choice that was
  discarded, what a command leaves out, where two modules meet. A `grep` finds a name, not a reason.
- **Documentation that says when it is wrong.** Every claim cites a line, and `wikipoke check`
  lists the pages whose code moved and the citations that now point elsewhere. Hand-written docs,
  and docs an AI generated once, go out of date in silence.
- **Answers that stay answered.** The first time a question finds a gap it costs more than asking
  without a wiki: the agent reads the wiki, then the code. It then offers to file what it found, and
  from then on that question, and the same question put another way, is answered from the wiki.
- **The same answer at a predictable cost**, as long as the pages are well written. A vague page
  produces confident wrong answers just as reliably, which is why reading what gets filed is part
  of the work, not an extra.

When it pays off, and when it does not:

- **It pays off** in medium and large repositories where people and agents keep coming back to the
  same questions (triage, onboarding, support) and the answers cross modules. On a 1,480-file
  Laravel app, such questions cost 55% and 75% fewer tokens once the wiki had their answers.
- **It pays off least** in a small repository. Covered questions still come back cheaper (37% and
  49% fewer on two of them), but a search finds most things quickly there, and building the wiki
  took 70 to 100 questions to pay back.
- **It does not** for one-off questions, for questions that name something the code spells out (one
  `grep` finds it), or in a team that will not read what its agents file.
- **It loses** where the code changes faster than anyone runs a reconcile: `check` says which pages
  went stale, but a wiki nobody reconciles is a list of stale pages. It is not for documentation
  for end users either: it documents the code for whoever changes it. And not every covered
  question gets cheaper: one of six on that Laravel app cost 7% more, and the first time a question
  finds a gap it costs more than exploring, because the answer gets filed too.

How to use it for that:

- **Seed small, then grow with the questions.** A seed draws the map and the main flows (about 5M
  tokens on that Laravel app), and each gap a question finds is filed once (0.2M to 0.8M).
  `/wikipoke-ingest all`, which gives every part of the code a pass, cost 39M there: it is for
  documentation you want to publish, not for saving tokens.
- **Judge it by the second question, not the first:** what it costs, and whether it is right, when
  someone asks again.

Still unmeasured: whether the wiki beats a well-kept `AGENTS.md` plus `grep`, and what it is worth
to people reading it rather than to agents.

## Features

What a repository gets once wikipoke is installed:

- 🧠 **Three skills, for any agent.** `wikipoke-ingest` seeds the wiki, reconciles it with what
  changed, or documents a part you point it at; `wikipoke-query` answers from the wiki before
  opening code; `wikipoke-lint` explains what is wrong and, with `--deep`, reads the pages for
  contradictions and gaps. Installed where Claude Code looks (`.claude/skills/`) and where other
  agents do (`.agents/skills/`).
- ✂️ **An `AGENTS.md` about the code, not the wiki** (experimental). `wikipoke-agents` audits or drafts the root
  `AGENTS.md` and the nested ones a subdirectory really needs. It keeps only what an agent would
  get wrong without it, checks every statement against the scripts, CI and git history, and shows
  the change as a diff before writing it. It usually cuts more than it adds, and the result never
  mentions wikipoke.
- 🕰️ **A wiki that knows when it is out of date.** Every page names the files it documents and the
  commit it was checked against, so `wikipoke check drift` lists the stale pages and every
  `path:line` citation the code has moved, with the line it points at now. It survives a squash or
  rebase merge, which throws that commit away: each page also carries what its sources hashed to,
  so the answer does not depend on how the team merges.
- 🧷 **The page, when the agent opens the file.** `wikipoke pages <file>` lists the pages that
  document a file and the decisions that constrain it, from the code's side. With the `context`
  hook, Claude Code and OpenCode get that line the moment the agent opens or edits the file, once
  per page and session: the agent reads the map before exploring, and is told about a decision
  before it changes the code that decision constrains.
- 📋 **Coverage as a backlog.** The code no page covers, grouped by folder, so the next pass knows
  where to go, and a count of what the ignore list hides.
- 🩺 **Lint for the wiki.** Missing fields, broken links, sources that no longer exist, citations that
  land on a blank line, pages nothing links to.
- 🗺️ **The atlas.** The wiki in a browser, redrawn live while an agent writes it, or exported as a
  static site; with a graph of how the pages link, the way Obsidian draws a vault.
- 🔔 **Optional hooks.** A notice after each commit or when an agent session starts, for
  git, Claude Code, OpenCode, Grok Build (formerly Cursor) and `AGENTS.md`. Silent when the wiki is current, and none of
  them ever writes it.
- 🧭 **Decisions caught while they are made** (optional, and the one feature that changes how
  agents work in your project: [read this first](#5-the-decisions-behind-the-code)). With the
  `decisions` hook, or by launching `/wikipoke-implement`, the agent that writes the code jots down the choices worth
  keeping — what it chose, what it discarded and why — in an uncommitted inbox, and the next
  `wikipoke-ingest` turns them into decision pages. Only what clears a strict bar the project
  sets in its `CONVENTIONS.md`: a new dependency, an architectural pattern, a choice hard to undo.
- 🗣️ **Decisions people took, written down.** Tell the agent what you decided and why, in your own
  words (`/wikipoke-decision <the decision>`), and it writes the decision page: it asks for the
  alternative you set aside if you did not say it, finds the code it constrains and the pages it
  relates to, warns when the code says otherwise, and shows the draft before writing anything. A
  decision not carried out yet is kept as planned until the code catches up
  ([use case 6](#6-a-decision-a-person-took)).
- 💸 **Fewer tokens on the questions it covers.** 37% to 49% fewer on two small repositories; on a
  large one, 21% to 75% fewer on five of six questions once their answers were filed, and 7% more
  on the sixth. The first time a question finds a gap it costs more than asking without a wiki
  ([details](#does-it-save-tokens)).
- 🪶 **Any language, no runtime dependencies.** Node 22.18 and git. The schema is a Markdown file the
  project owns and edits, page types included; `--json` and `--strict` fit it into CI.

## Use cases

Seven ways to run it, start to finish. Commands starting with `/` go to your agent; the rest run in
a terminal.

### 1. The whole system, from scratch

The skills write the wiki, the hooks notice when it falls behind, and each pass brings it back.

1. `npm install -D wikipoke` (or `pnpm add -D wikipoke`), then `npx wikipoke init` in the repository.
2. At the hook prompt, name `git` for a notice after each commit, plus the one for your agent:
   `claude`, `opencode`, `cursor` or `agents`.
3. `/wikipoke-ingest` seeds the wiki: the architecture, the main flows, a page per subsystem.
4. Commit `wiki/`, the skills and the hook files, so everyone who clones gets them. Only the `git`
   hook has to be installed again in each clone, unless the repository uses husky 9: then it lives
   in `.husky/post-commit` and travels with the rest.
5. From then on, a commit or a new agent session says when the code has moved past the wiki, and
   `/wikipoke-ingest` rewrites only the pages whose code changed.

### 2. Questions that stay answered

`wikipoke-query` answers from the wiki, and what it has to dig out of the code can go back in.

1. Ask through the skill: `/wikipoke-query how are invoices rounded?`
2. The agent searches the wiki for the question's terms, reads the pages that match in the same
   step, and answers citing them. If the wiki does not cover it, it reads the code, answers with
   `path:line` citations, and says the wiki had a gap.
3. It offers to file the answer back, as a section on an existing page or as a new page. Say yes.
   That first answer cost more than asking without a wiki: the agent read the wiki, then the code.
4. It writes the page, links it from its neighbours, adds it to `index.md` and `log.md`, and runs
   `wikipoke check lint`. Read what it filed: a section that leaves out a case is worse than none.
   The next person, or the next agent, who asks finds it there, and pays less than asking without
   the wiki.

### 3. The skills without the notices

After the first pass, keep the wiki and the skills, and stop being told that the wiki is behind.

1. `wikipoke init` and `/wikipoke-ingest`, as above.
2. `wikipoke hooks` lists what is installed; `wikipoke hooks remove git claude` takes those out. The
   last one takes the notifier with it.
3. `/wikipoke-query`, `/wikipoke-ingest` and `/wikipoke-lint` keep working whenever you name them.
4. Nothing warns you now, so check when it matters, for instance when you close a feature:
   `wikipoke check drift`, then `/wikipoke-ingest` to catch up. `wikipoke hooks add <name>` brings
   a hook back.

### 4. Documentation to read and publish

The ingest writes the pages; the atlas puts them in a browser, or in a folder you can publish.

1. `wikipoke init`, then `/wikipoke-ingest` to seed the wiki.
2. `wikipoke check coverage` lists the code no page covers yet; `/wikipoke-ingest src/billing`
   documents one of those parts, and `/wikipoke-ingest all` gives every part a pass. That is the
   expensive way in — about 39M tokens on a 1,480-file app — and worth it when the site is the goal.
3. `wikipoke atlas` serves the wiki at http://127.0.0.1:4747. Left open during a pass, it redraws
   each page as the agent writes it.
4. `wikipoke atlas --out site` exports it as a static site, with citations pointing at your GitHub
   or GitLab remote. Publish the folder wherever you host static pages.

### 5. The decisions behind the code

The code keeps every choice and none of the reasons. Here the agent writes the reason down while
it still knows what it discarded, and the wiki keeps it.

> [!WARNING]
> **This is the one part of wikipoke that changes how agents work in your project, not only what
> they read.** Everything else waits for a person to launch a skill. With the `decisions` hook on,
> every agent that reads `AGENTS.md` and writes code here is told to stop at each choice that
> clears the bar, write a note, and sweep its diff before finishing — in every task, whoever
> asked for it. Concretely, it:
>
> - adds a block to `AGENTS.md`, which you commit, so every clone and every teammate's agent
>   gets it;
> - creates `wiki/.inbox/`, a folder agents write into and git never sees;
> - puts the notes in front of the next `/wikipoke-ingest`, which writes `decisions/` pages from
>   them — pages that become part of your wiki and of every answer drawn from it;
> - costs some tokens and reading on every implementation, even when no note comes out of it.
>
> Turn it on when the team wants decisions kept, with the bar it agrees on, and say so to whoever
> works in the repository. `wikipoke hooks remove decisions` takes the block out. If you would
> rather choose case by case, skip the hook and name `/wikipoke-implement` when you want notes.

1. `wikipoke init` and `/wikipoke-ingest`, as above.
2. Pick one of the two ways in, they are alternatives:
   - **Always**: `wikipoke hooks add decisions` asks every agent that reads `AGENTS.md` to take
     notes whenever it writes code here.
   - **When you ask**: `/wikipoke-implement <plan>` takes notes only for that piece of work. It
     runs only when named, never on a plain "implement X".
3. Read `## Decisions worth recording` in `wiki/CONVENTIONS.md`. That is the bar, and it starts
   strict: a new runtime dependency, an architectural pattern, or a choice hard to reverse; no
   routine fixes, linter preferences or anything the code already says. Widen or narrow it there;
   a wider variant waits, commented, in the same section. Most tasks leave no note.
4. The agent writes one note per decision in `wiki/.inbox/`, which is never committed.
   `wikipoke check drift` counts them as `pending`, and the notifier says so.
5. Before the branch or the worktree goes away, `/wikipoke-ingest` turns the notes into
   `decisions/` pages, checked against the code and linked to the rest of the wiki, and deletes
   them. It applies the bar again and drops what does not clear it.

### 6. A decision a person took

Many decisions are taken by people, in a meeting, a review or a conversation, and the code keeps
none of their reasons. Here you give the reason and the agent writes the page.

1. `wikipoke init` and `/wikipoke-ingest`, as above: the page needs a wiki to link into.
2. Tell the agent the decision, what you chose, what you set aside and why:
   `/wikipoke-decision we keep the CLI read-only: a writing CLI would need a lock and a staging
   area, and the skills already write`. A plain "record this decision: …" works too.
3. If something is missing, usually the alternative you set aside, it asks, one question at a
   time. With no alternative at all it says there is no decision to record, and points a rule to
   `AGENTS.md` instead.
4. It reads the wiki and the code. An existing decision page on the same subject is extended, or,
   if the new decision reverses it, superseded. When the code does not do what you decided, it
   says so with the file and line, and you choose: record it as planned, for code still to come,
   or correct what you told it. When the decision leaves open something the code depends on, it
   asks you that one question too. A policy with no code behind it cites the file that states it,
   such as `AGENTS.md` or a CI workflow.
5. It shows the page and every other change, and writes only after your yes. Then it runs
   `wikipoke check lint`.

What it changes in your project:

- `init` writes one more skill, `wikipoke-decision`, in both skill homes. An agent may load it on
  its own when you ask it to record a decision, but it writes nothing until you approve the draft.
- Each yes writes a page in `wiki/decisions/`, a link to it from the pages it relates to, a line in
  `wiki/index.md` and an entry in `wiki/log.md`, all files you commit. It never touches your code,
  `.wikipoke-state.json` or the inbox, and commits nothing on its own.
- Decision pages may carry three keys besides the template's: `decided_by: person` (or `agent`,
  for one that came from a note); `planned: true` while the code does not carry the decision out,
  which the next `/wikipoke-ingest` after that code lands drops; and `status: deprecated` on a
  decision another one reversed, with `superseded_by:` naming the one that replaced it, which keeps
  the old page as history. A reversal that is still planned leaves the old page in force; the
  ingest that drops `planned:` marks it. `status` and `superseded_by` are the
  [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format)'s own keys,
  so the wiki stays a valid bundle; `wikipoke check lint` checks them, and ignores the other two.

### 7. The documentation you already have

ADRs, a `docs/` tree, design notes: what they record, the decisions above all, is what a seed from
the code can only infer.

```text
/wikipoke-ingest docs/adr
```

- The agent inventories the documents without touching them, classifies each one (a decision, a
  description of a component or flow, documentation for users, out of date), and checks every
  claim against the code.
- It shows a migration map, what each document becomes and what it leaves out and why, and writes
  only after a yes. ADRs become decision pages with `decided_by: person`; a superseded one becomes
  `status: deprecated` with `superseded_by:`. Each page links to the document it came from.
- It never moves, edits or deletes the documents. Retiring them, or replacing them with a link to
  the wiki, is your call.

## Install

Node 22.18 or later and git. Wikipoke has no runtime dependencies: the CLI is TypeScript
compiled to plain ESM on install, and everything it needs at run time is in Node's standard
library. Two libraries travel inside the package instead of being installed with it:
[marked](https://marked.js.org), which renders Markdown in atlas's page, and
[@clack/prompts](https://github.com/bombshell-dev/clack), which draws `init`'s questions. Both are
devDependencies the build copies or bundles next to the compiled code, with their licences.

```sh
npm install -D wikipoke        # in a JavaScript project; run it as `npx wikipoke`
pnpm add -D wikipoke           # the same with pnpm; run it as `pnpm wikipoke`
npm install -g wikipoke        # any other repository, any language: `wikipoke` everywhere
```

The commands in this README are written as `wikipoke …`; with a local install, prefix them with
`npx` or `pnpm`.

To run the latest unreleased code, `github:webreactiva/wikipoke` works in either
command, and `npm run link` inside this repository compiles it and puts `wikipoke` on your `PATH`
(`npm run unlink` takes it off again).

> [!WARNING]
> Don't point a project at a checkout with `npm install -D ../wikipoke`: npm links the folder and
> runs its `prepare` there, which fails unless the checkout already has its own devDependencies,
> and the project's `package.json` ends up naming a path that exists only on your machine. Link it
> globally instead; the hooks find a global `wikipoke` as well as a local one.

**Where each agent finds it.** `init` writes the skills to both `.claude/skills/` and
`.agents/skills/`, so every agent below finds them without a step of yours; what differs is the
instruction file each one reads and the hooks that reach it. As the runtimes documented it in
December 2026 (they move these folders: check yours if a skill does not show up):

| Agent | Reads the skills from | Reads instructions from | Hooks that reach it |
| --- | --- | --- | --- |
| Claude Code | `.claude/skills/` | `CLAUDE.md`; `AGENTS.md` only where no `CLAUDE.md` exists, which is why `agents` adds an `@AGENTS.md` import | `claude`, `context`, `agents`, `decisions` |
| Codex CLI | `.agents/skills/` | `AGENTS.md` | `agents`, `decisions` |
| OpenCode | `.agents/skills/`, `.claude/skills/` | `AGENTS.md` | `opencode`, `context`, `agents`, `decisions` |
| Grok Build (formerly Cursor) | `.agents/skills/`, `.claude/skills/` | `.cursor/rules/`, `AGENTS.md` | `cursor`, `agents`, `decisions` |
| Gemini CLI | `.agents/skills/` | `GEMINI.md`; `AGENTS.md` once its `context.fileName` setting lists it | `agents`, `decisions`, with that setting |
| GitHub Copilot | `.agents/skills/`, `.claude/skills/` | `AGENTS.md`, `.github/copilot-instructions.md` | `agents`, `decisions` |
| Claude apps (claude.ai, desktop) | a skill folder uploaded as a zip | — | none |

The `git` hook reaches whoever commits, in any agent or none. The Claude apps can load a skill, but
they have no checkout, no git and no CLI to run it against, so wikipoke does not work there. A skill
is named as `/wikipoke-query` in Claude Code and Grok Build and as `$wikipoke-query` in Codex, and every
agent above also picks one from its description when the request matches.

Then, in the repository:

```sh
wikipoke init
```

In a terminal, `init` asks one thing at a time: where the wiki should live (`wiki/` unless you
say otherwise), a yes to the list of files it is about to write — nothing is written before that,
and a cancel there exits 1 — and which hooks you want. Above the hook checklist it says what each
one touches, whether it is committed, and which are installed or outdated. Hooks your agent's
files suggest start ticked; unticking one that is installed leaves it alone. Choosing another
folder for an existing wiki starts a new, empty one there, and `init` says so before asking:
moving the pages is yours to do. `--dir` answers the first question in advance; `--yes` asks
nothing, like a run with no terminal. It ends by saying how to start: in your
agent, run the `wikipoke-ingest` skill (`/wikipoke-ingest` in Claude Code) to seed the wiki. It
draws the avenues (architecture, the main flows, one page per subsystem) and stops; later passes
grow it one part at a time.

**Installing through an agent.** An agent can run `wikipoke init` for you. With nobody at the
terminal — or with `--yes`, for an agent whose commands run in a real terminal — there are no
questions: `init` writes the files at once, installs no hook, and hands the
decision to the agent instead of dropping it: it prints what is missing, what each hook would do,
and the command. Which one fits is something the agent knows about itself and `init` cannot see —
so it asks you, and runs `wikipoke hooks add <name>`. Nothing installs a hook on its own.

## What `init` writes

| File | Owner | Purpose |
| --- | --- | --- |
| `wiki/CONVENTIONS.md`¹ | the project | the schema: page types, the template, the writing rules |
| `wiki/.wikipokeignore`¹ | the project | files that never count for coverage (tests, lockfiles, …); a `!` line brings some back |
| `.agents/skills/wikipoke-*/SKILL.md` | wikipoke | the skills, for agents that read the neutral folder |
| `.claude/skills/wikipoke-*/SKILL.md` | wikipoke | the same skills, for Claude Code, which reads only this one |

¹ Or the directory `--dir` set, see below.

To add a page type of your own (a `runbook`, an `incident`), add a row to the "Page types" table
in `wiki/CONVENTIONS.md` and an entry under "Where each type comes from": what a page of that type
holds and where its evidence is. The row lets `wikipoke check` accept the type; the entry is what
the skills read to write, file and look for those pages.

Both skill homes are always written. Claude Code reads only `.claude/skills` and runs perfectly
well against a checkout with no `.claude/` and no `CLAUDE.md` in it, so there is nothing in a
repository to detect it by; writing the skills for an agent that never comes costs a few inert
Markdown files, and not writing them costs the agent every skill it has. A skill is inert either
way — nothing runs one until a person names it — which is the whole reason hooks are treated
differently below.

`init` never writes pages, `index.md`, `log.md` or `.wikipoke-state.json`: the first ingest pass
does.

**Somewhere other than `wiki/`.** `wikipoke init --dir docs/wiki` puts the wiki there and writes a
one-line `.wikipoke.json` so every later command agrees. The skills, the hooks and the schema are
written with the real path in them, so nothing has to look it up. To move an existing wiki, move
the folder, edit `.wikipoke.json` and run `init` again to refresh the skills.

## Hooks (optional)

A hook tells you or your agent, at the right moment, that the wiki has fallen behind. Every hook
but `decisions` and `context` runs the same notifier, `wiki/.wikipoke-hook.sh`, which prints what `drift` finds, stays silent
when the wiki is current, and never fails or calls a model. None of them writes the wiki. Coverage
stays out of it on purpose: that backlog is meant to outlive every pass, and a notifier that
repeats it at every commit and every session start is never silent, which is how a notifier gets
muted.

```mermaid
sequenceDiagram
    actor You
    participant Hook as hook + notifier
    participant Agent
    participant CLI as wikipoke check
    You->>Hook: commit, or open an agent session
    Hook->>CLI: drift
    Hook-->>You: the wiki is 3 commits behind, 2 pages stale
    You->>Agent: /wikipoke-ingest
    Agent->>CLI: check drift --json
    CLI-->>Agent: stale pages, moved citations
    Agent->>Agent: read each stale page's diff, rewrite what changed
    Agent->>CLI: check
    CLI-->>Agent: sound
    Agent->>Agent: advance the checkpoint to HEAD
```

> [!IMPORTANT]
> **Install at least one.** Without a hook nothing ever tells you the wiki is stale —
> `wikipoke check` speaks only when someone runs it — and a wiki nobody is told about is one that
> quietly stops being true. `wikipoke hooks` says so whenever none is installed.

Only `git` has to be installed again in every clone, because `.git/hooks` is not versioned; the
others are ordinary repository files, so committing one covers everyone who clones.

```sh
wikipoke hooks                        # the list: which are installed, which are outdated
wikipoke hooks add git claude         # install some, or update installed ones
wikipoke hooks remove claude          # take one out
```

| Hook | Writes | Speaks |
| --- | --- | --- |
| `git` | `.git/hooks/post-commit` | after each commit, in your terminal (per clone) |
| `claude` | a `SessionStart` entry in `.claude/settings.json`, plus the Claude Code skills | when a Claude Code session starts |
| `opencode` | `.opencode/plugin/wikipoke.js` | when an OpenCode session starts, once per session |
| `cursor` | `.cursor/rules/wikipoke.mdc` | a rule Grok Build reads in every session, from the folder it kept from Cursor |
| `agents` | a delimited block in `AGENTS.md`, created if missing, and an `@AGENTS.md` import in `CLAUDE.md` | Codex, Claude Code and any agent that reads `AGENTS.md` |
| `decisions` | its own block in `AGENTS.md`, and `wiki/.inbox/.gitignore` | never: it asks agents to note decisions as they work ([use case 5](#5-the-decisions-behind-the-code)) |
| `context` | a `PreToolUse` entry in `.claude/settings.json`; `.opencode/plugin/wikipoke-context.js` where the project uses OpenCode | when the agent opens or edits a file a page documents ([below](#the-context-hook)) |

The notifier is written with the first hook that runs it and removed with the last. `decisions`
does not run it, so on its own it tells nobody the wiki is behind: pair it with one that does.
`hooks remove decisions` keeps the inbox's ignore file while notes are still in it.

### The `context` hook

The notifier says when the wiki is behind; `context` says where it is. Before Claude Code reads,
edits or writes a file, it runs the notifier in its other mode, `sh wiki/.wikipoke-hook.sh
context`, which hands the tool call to `wikipoke pages --hook`. When pages document that file, the
agent gets a few lines next to the tool result:

```text
src/billing/invoice.ts is constrained by a decision recorded in the code wiki. Keep to it, or tell the person before departing from it:
- wiki/decisions/round-per-total.md: Why invoices round once per total, not per line.
The code wiki documents src/billing/invoice.ts; a change here may leave these pages stale. Read the page before exploring further: it maps the flow and cites the lines.
- wiki/components/billing.md (entity): What the billing module owns, from cart to invoice.
```

It reads the shell too. Agents often open a file with `cat`, `sed -n` or `head`, and change one with
`sed -i`, `perl -pi`, `tee` or a redirection. For a shell command, the hook picks out the files such
plain commands read or change, and answers as if the agent had used the file tool. It reads only
what it can read with confidence: a variable, a glob or an unknown program gives no answer, never a
guessed one. It never runs the command, and a command it cannot read costs about as long as any
other call, a fifth of a second.

Each page is named once per session, and a decision once more, the first time the agent edits
code it constrains. A file no page documents, a page that is `deprecated`, a missing CLI and
anything that goes wrong all produce nothing: the hook runs before every file an agent opens, so
it never fails and never blocks. It answers in about a fifth of a second and calls no model. The
only thing it writes is the list of pages it has already named, one small file per session in the
system's temporary folder; nothing in the repository.

In OpenCode the plugin does the same after the tool runs, appending the lines to its result. Other
agents have no such hook: the `agents` and `cursor` blocks tell them to run `wikipoke pages <file>`
before changing a file, and `wikipoke-implement` does it as a step.

It is the one hook that speaks while an agent works rather than when a session starts, which is why
`init` never ticks it on its own. It does not tell anyone the wiki is behind: keep a notifier
beside it.

## Files wikipoke manages

Files owned by the project (`CONVENTIONS.md`, `.wikipokeignore`) are written once and never
overwritten; when `CONVENTIONS.md` differs from the template a newer wikipoke ships, `init` and
`update` say so, name the template and how to compare it, and leave what to carry over to the
person: the notice tells an agent that runs them to report the difference, not to replace the file. Files owned by wikipoke carry
a `managed by wikipoke` line. A file in their place that lacks that line is left alone, and the
command says what to add by hand. In shared files (`.claude/settings.json`, `AGENTS.md`) wikipoke
adds and removes only its own entry. `CLAUDE.md` gets one line, `@AGENTS.md`, because Claude Code
reads `AGENTS.md` only where no `CLAUDE.md` exists, and some of its sessions not at all: the `agents` and `decisions` hooks add it, or create a
`CLAUDE.md` holding only it, unless the file already imports `AGENTS.md` or is a link to it (only
a `.claude/CLAUDE.md` gets `@../AGENTS.md`). Removing a hook leaves the line while `AGENTS.md`
exists, since it is how Claude Code reads the project's own rules too, and takes it out once
`AGENTS.md` is gone.

**After upgrading wikipoke**, run `wikipoke update`, in one step with the upgrade:

```sh
npm install -D wikipoke@latest && npx wikipoke update
```

It refreshes the skills and updates the hooks an older version installed, and prints each file it
changed. It installs no hook that was not there, and keeps `CONVENTIONS.md` and `.wikipokeignore`,
which are the project's: it says when the shipped `CONVENTIONS.md` has changed and how to compare
the two, and what to carry over is yours to decide. `wikipoke init` also refreshes the skills, but only lists the outdated hooks.

## The skills

| Skill | What it does |
| --- | --- |
| `wikipoke-ingest` | seeds the wiki; reconciles pages with what changed since the checkpoint; or, given a path or a topic, documents a part no pass has covered (`all`: every part, one pass each) |
| `wikipoke-query` | answers from the wiki first, falls back to the code, and offers to file the answer back |
| `wikipoke-lint` | explains what `check` found; with `--deep`, reads the pages for contradictions, facts stated on two pages, expired claims, gaps, and the flows and decisions coverage cannot ask for |
| `wikipoke-decision` | writes a decision a person took, in their words, as a decision page: asks what is missing, checks it against the code, shows the draft and writes after a yes |
| `wikipoke-implement` | implements a plan and notes the decisions worth keeping in `wiki/.inbox/` as it goes; runs only when you name it |
| `wikipoke-agents` *(experimental)* | audits or writes `AGENTS.md`, and the nested ones a subdirectory needs, about the code and not the wiki; shows the change as a diff and writes only after a yes |

`wikipoke-agents` is the one skill that does not touch the wiki, and it does not need one: it works
from the scripts, the CI, the toolchain's configuration and the `fix` commits in git history. It
judges the file one statement at a time and keeps a statement only if an agent would get something
wrong without it, the repository can back it up, and one `ls` or `grep` would not find it. The
content always goes in `AGENTS.md`, and `CLAUDE.md` becomes a single `@AGENTS.md` import, so every
agent reads the same file. It is experimental: it has been tried on this repository only, and
whether agents make fewer mistakes with the file it writes is not measured yet.

> [!TIP]
> Ask questions through `/wikipoke-query <question>`. An agent does not always reach for the wiki
> on its own, and the saving below is only there when it does.

`wikipoke-ingest` decides what kind of pass to run from the arguments and the wiki's state, so the
same command seeds a new repository and keeps an old one current:

```mermaid
flowchart TD
    run(["/wikipoke-ingest"]) --> inbox["<b>drain the inbox</b><br/>decision notes become pages<br/>(a seed does it after the avenues)"]
    inbox --> arg{"a path or topic given?"}
    arg -- yes --> part["<b>ingest a part</b><br/>document that path or topic<br/>checkpoint untouched"]
    arg -- no --> state{"a checkpoint exists?"}
    state -- no --> seed["<b>seed</b><br/>the map, the main flows,<br/>one page per subsystem"]
    state -- yes --> reconcile["<b>reconcile</b><br/>only the pages whose<br/>code changed"]
    part --> verify["wikipoke check passes"]
    seed --> verify
    reconcile --> verify
    verify --> done(["log.md entry · checkpoint to HEAD<br/>(seed and reconcile)"])
```

## Does it save tokens?

<p align="center"><img src="assets/tokens.svg" width="100%" alt="Tokens to answer can we give a user more AI tokens? in a Laravel app with 1,480 code files: 200k with no wiki, 254k the first time with a wiki whose page only points at the code, and 100k (−50%) once the answer is filed."></p>

Sometimes. It saves tokens on questions a page already answers, and costs more on the ones it does
not. Three repositories, one model (glm-5.3-flash through OpenCode), a fresh session per question.
Tokens are everything the model processed (input, cached input and output) over the whole answer.

**Two small TypeScript repositories**, same code on two branches, one with a seeded wiki; three
questions a wiki page covers, three runs each:

| Repository | No wiki (median tokens per question) | With `/wikipoke-query` | Tokens | Cost |
| --- | --- | --- | --- | --- |
| a library: 32 source files, ~11k lines, a third of them comments | 308k | 157k | −49% | −40% |
| a CLI: 39 source files, ~7.5k lines, 7% comments | 384k | 242k | −37% | −48% |

**A Laravel application with 1,480 code files**, triage questions of the kind a team asks about a
bug or a feature, each asked without the wiki (the folder moved out), with a wiki whose page only
pointed at the code, and again once the answer had been filed. Medians of 1 to 5 runs:

| Question | No wiki | Wiki, page points at the code | Wiki, answer filed |
| --- | --- | --- | --- |
| a team member cannot see premium content | 425k | 133k | 105k (−75%) |
| a subscriber never got the welcome email | 232k | 200k | 105k (−55%) |
| can we give a user more AI tokens? | 200k | 254k | 100k (−50%) |
| do we have a GDPR data export? | 102k | 186k | 75k (−26%) |
| the welcome link stopped working | 126k | 263k | 100k (−21%) |
| a private podcast feed stopped updating | 101k | 203k | 108k (+7%) |

The saving comes from steps, not from shorter reads. Every step re-sends the whole conversation —
some 20k to 30k tokens of system prompt and tool definitions before anything is read — so an answer
costs roughly its number of steps. Without the wiki the agent searches and opens files until it has
the picture. With it, it reads the pages and opens code only for what they lack: when a page holds
the answer that is three or four steps, and when it only points at the code the agent pays for the
wiki and then for the code, up to twice what the question cost without it. That first answer is
the moment `wikipoke-query` offers to file what it found, and once filed the same question, and the
same question put another way, came back from the wiki alone.

Where the wiki helps least: a question that names something the code spells out ("GDPR" is in the
export command's description) is found by one `grep`, so a wiki can only just beat it, and did so
only once the skill searched and read the pages in a single call. Where it helps most is the
question that crosses modules with no word to search for, where the agent without it sometimes
spawned subagents and spent 400k to 500k.

The same runs showed more than tokens:

- **Name the skill when you want the saving.** Left to decide, the agent opened the wiki in 17 of
  18 runs with the current skill description and saved about as much (−50% and −38% median), but
  in only 3 of 9 on the library with an earlier description that fired on "how does X work", and
  every skipped wiki is paid in exploration. `/wikipoke-query` removes the guess.
- **A page is only as good as its sentences.** One page explained two cases in the same paragraph.
  Four of six answers that read it merged them, while every answer that read the code kept them
  apart; rewritten with one sentence per case, six of six were right. On the Laravel app a page
  that left out which way an adjustment's sign works led two answers in three to state it backwards
  with confidence; once filed, three of three were right. `CONVENTIONS.md` carries the rule.
- **Read what gets filed.** Two of the first four filings left out part of what had been asked,
  and one kept a false sentence from before. The skill now re-reads a filed section against the question, and the next two were complete.
- **The wiki costs tokens to build, and pays back only through questions.** Covering the library's
  whole backlog took about 14M tokens, paid back after roughly 70 to 100 questions. On the Laravel
  app a seed took about 5M, covering everything took 39M (and claimed folders nobody had read until
  the skill forbade it), and filing one gap 0.2M to 0.8M. A seed plus the gaps your questions find is
  the cheap way in; `all` makes sense for documentation you want to publish, not for saving tokens.

> [!NOTE]
> One model, 1 to 5 runs per cell and a wide spread (one no-wiki answer on the CLI took 1.6M
> tokens), and 4 of 24 Laravel runs where the model returned no answer at all. This measures these
> repositories, not yours.

## How it compares

Other tools give a codebase a wiki too. What sets wikipoke apart is not that an agent writes the
pages, which most of them do, but what happens to a page once the code moves on. As of December
2026, from each project's own documentation:

| | Who writes it | Where it lives | When the code changes | The why behind the code |
| --- | --- | --- | --- | --- |
| [DeepWiki](https://docs.devin.ai/work-with-devin/deepwiki-mcp), [Google Code Wiki](https://codewiki.google) | the service, the whole wiki at once | hosted; public repositories, private ones paid or not at all | the service regenerates it | what the code shows |
| [deepwiki-open](https://github.com/AsyncFuncAI/deepwiki-open), OpenDeepWiki, [CodeWiki](https://arxiv.org/abs/2510.24428) | a pipeline you run, the whole wiki at once | your machine | you run it again | what the code shows |
| Skills after [Karpathy's LLM wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) | your agent, page by page | Markdown in a folder | the next ingest, if someone runs it | what the sources say |
| [Swimm](https://swimm.io) | people, with snippets tied to the code | its platform and the repository | routine changes synced, the rest flagged in CI | what people write |
| [Mintlify Autopilot](https://www.mintlify.com/docs/autopilot), docs-drift actions | an agent in CI | your docs site | the agent proposes a pull request | what the code shows |
| **wikipoke** | your agent, page by page, a person reviewing each pass | Markdown in the repository, an [OKF](https://github.com/open-knowledge-format/open-knowledge-format) bundle | `check drift` names the stale pages and every citation the diff moved; the agent rewrites those | decision pages, written as decisions are taken |

**Why `path:line`, when a grep of the whole file would do.** Some LLM-wiki skills leave line
citations and source hashes out on purpose: the errors they saw were a value missing from its
source, and a search of the whole file catches that. In code the costlier failure is the other
one: the value is still in the file, and the code around it now does something else. "The
adjustment is added to the balance" stays true to a grep after the sign flips. A citation ties the
sentence to the lines it rests on, so `drift` knows which claims a diff touched and where each line
went, and `lint` knows when one now lands on a blank line or a closing bracket. On the Laravel app
above, a page that left the sign of an adjustment unclear led two answers in three to state it
backwards, with confidence. The fix was a better sentence; what found the page was the question,
and what keeps the corrected sentence true is the citation under it.

**Why a hash beside the commit.** A pass usually runs on a branch, and a squash or rebase merge
throws away the commit every page it touched was checked against. A wiki pinned only to commits
reads as broken on main after every such merge; `sources_key:` keeps each page checkable whatever
the team's merge style ([#3](https://github.com/webreactiva/wikipoke/issues/3)).

**Why reconcile instead of regenerate.** Regenerating is simple and keeps nothing: a decision
someone explained, an answer filed after a costly question, a case a reviewer had a page split
into two all go with the next run. Wikipoke rewrites only the pages whose code moved, and only
when someone runs the pass, which is the price: nothing updates the wiki on its own, and nothing in
it changed without someone asking.

**What it does not do.** No hosted service and no chat window: the agent you already use is the
interface. No diagrams of its own. No whole-wiki run unless you ask for one (`/wikipoke-ingest
all`). And no claim that it beats a well-kept `AGENTS.md` plus `grep`, which is not measured yet.

## `wikipoke check`

```sh
wikipoke check              # all three
wikipoke check drift        # commits not indexed, stale pages, citations the code moved, pending decision notes
wikipoke check coverage     # tracked files no page's `sources:` claims
wikipoke check lint         # fields, types, links, citations, dead and over-broad sources, orphans
wikipoke key [<page>...]    # what each page's sources hash to now, for its `sources_key:`
wikipoke pages <file>...    # the pages that claim or cite each file, decisions first, and whether they are stale
```

`--json` for the skills, `--strict` to exit 1 on any finding but the squash warning below (CI),
`-v` to list every file.
`--against <ref>` measures drift on that commit instead of your working tree, so the answer is the
same from any branch: `wikipoke check --against origin/main --strict` in CI on main. Drift reads
both the code and the wiki (pages, checkpoint, `.wikipokeignore`) from the ref; lint and coverage,
which `check --against` also runs, still read the checkout.
That recipe holds after a squash or rebase merge of a branch that ran a pass. The checkpoint then
names a commit main does not have, so drift counts from the merge, the last commit that wrote that
checkpoint, and says so once main moves past it. CI needs the full history for that
(`fetch-depth: 0`): a shallow clone reports the checkpoint as broken. The pages the pass re-stamped
warn that their `synced:` is gone, and `--strict` does not fail on that warning: it is debt the
next reconcile pass clears by re-reading those pages against the code.
A plain run exits 1 only on lint errors. Pending decision notes never fail it, and CI never
sees them: the inbox is not committed.

`check` and `check lint` also say how long since the last deep review of the pages, read from
`log.md`:

```text
lint      last deep pass: 41 days ago -> wikipoke-lint --deep
lint      last deep pass: never -> wikipoke-lint --deep
```

This line is information: it fails nothing, not even with `--strict`. `--json` gives the day as
`lint.lastDeepLint` (`null` for never). It turns yellow when the pass is more than 30 days old; with
no pass at all, the 30 days count from the first day in the log, so a freshly seeded wiki is not
due. `check drift` never prints it, so the notifier stays silent on a current wiki.

`wikipoke pages` asks the index the other way round: from a file to the pages that document it.

```text
$ wikipoke pages src/lib/drift.ts
src/lib/drift.ts
  decisions/content-key           decision  Why every page carries a content key… (cites :179, :184)
  components/checks               entity    What drift, coverage and lint each decide… (cites :69, :140)
  concepts/two-axes-of-staleness  concept   Why the wiki tracks both a repository checkpoint… stale
```

A page appears when its `sources:` claim the file or its body cites a line of it. Decisions come
first, a `deprecated` one last with the page that replaced it; `stale` and `unchecked` say what
drift would. A file no page documents says so, and whether `.wikipokeignore` keeps it out on
purpose. Paths are read from where you type them. `--json` gives the same for the skills; `--hook`
reads an agent's tool call on stdin instead, for [the `context` hook](#the-context-hook). It reads
and prints, like every other command but `init` and `hooks`.

**Size budgets (optional).** The wiki saves tokens while an agent with no memory finds its way in a
few reads, and a growing wiki loses that quietly: `index.md` becomes the most expensive file to
read, pages get long, some end up far from the index. A project that wants lint to watch for it
sets budgets in `.wikipoke.json`:

```json
{ "budgets": { "index": 4000, "page": 3000, "hops": 2 } }
```

`index` and `page` are approximate tokens (a quarter of the characters: wikipoke ships no
tokenizer), `hops` the most links an agent follows from `index.md` to reach a page. Lint then warns
about each one exceeded. With `hops` set, `index.md` may list areas instead of every page, each
area's page linking down to its own, and the distance replaces "not listed in index.md". Without
`budgets`, nothing is measured and nothing is printed. They are warnings: a plain `check` stays
green, and `--strict` fails on them only in a project that turned them on.

## `wikipoke atlas`

```sh
wikipoke atlas              # the wiki at http://127.0.0.1:4747, redrawn as pages change
wikipoke atlas --port 8080
wikipoke atlas --out site   # the same page as a static site: open index.html, or publish the folder
```

A reader for people. Pages are grouped by the `type:` values in `CONVENTIONS.md`, and each one
opens with its `responsibility`, the date and commit it was last checked against (`synced:`) and
its sources. It ends with the pages it relates to and the ones that link to it, and with a plain
note for each caveat it carries: that part of it is reconstructed (`confidence: inferred`), or
that files changed after it was checked (what drift calls stale), naming them. Headings
make a table of contents beside the page, and `/` filters the page list.

![A page in wikipoke atlas: the page list grouped by type, the page with its sources and the commit it was checked against, and the table of contents and local graph beside it](assets/atlas-page.webp)

The graph draws the pages as nodes and their links as edges, the way Obsidian does: a view of its
own, where you zoom, pan and drag, and a small one beside each page with that page's neighbours.
Nodes are coloured by type, sized by how many links they have, and ringed when out of date;
hovering one lights up what it touches, and clicking it opens the page.

![The graph in wikipoke atlas: this repository's 21 pages as nodes coloured by type, joined by the links between them](assets/atlas-graph.webp)

Live, a citation opens the cited file at its line, served only if git tracks it, and the page
redraws when a file in `wiki/` changes, so an ingest pass can be watched as it lands. It stops at
the wiki: an edit to the code shows up as a stale page on the next redraw, not on its own.
Exported, citations point at the remote (GitHub or GitLab) at each page's `synced:` commit, which
is the code the page was last checked against, and the snapshot is taken at the moment you export.
`--out` writes only into a new or empty directory, or one a previous export made, and never
inside the wiki.

## A page

```markdown
---
title: Billing
type: entity
responsibility: How invoices are computed, rounded and taxed.
sources:
  - src/billing/
synced: a1b2c3d
---

Invoices round per line, not per total, because… See [the checkout flow](../flows/checkout.md).
```

`sources:` ties the page to the code and `synced:` to the commit it was checked against; together
they are how `drift` knows the page is stale. Links are plain Markdown, so `check` can verify every
one, and so are the citations in the body — `path:line`, or a link with a GitHub line anchor
(`#L42`). `drift` carries each citation through the diff from the commit that wrote it and says
which line it points at now — on a stale page, and on one re-stamped without its pointers being
moved — and `lint` re-reads each one and reports those that fall past the end of their file, on a
blank line or on a lone closing bracket. The full contract is in
the `CONVENTIONS.md` that `init` writes, and the valid `type:` values are the rows of its page-type
table.

**Readable without wikipoke.** A wiki is also an
[Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format) v0.3 bundle:
every file other than `index.md` and `log.md` has frontmatter a strict YAML parser reads, with a
`type`; `index.md` declares `okf_version: "0.3"`, and may name the wiki's `title` and a
one-sentence `description`; and `log.md` lists passes newest first, one `## YYYY-MM-DD` heading per
day. `lint` warns when a page, `CONVENTIONS.md`, the index or the log drifts from that, an index
that still declares `"0.2"` included; the next pass that writes the index or the log brings an
older wiki up to date. Pages carry more than OKF asks (`synced:`, `responsibility:`,
`confidence:`); OKF readers must keep keys they do not know and must not reject them. One name
means something else to OKF: its `sources:` is a list of `{ resource: … }` maps saying where a
concept came from, while wikipoke's is the list of code paths and globs a page documents. An OKF
reader warns about those entries and ignores them; wikipoke keeps the name, which every wiki
already written depends on. The skills also write OKF's own trust keys: `generated:` when a pass
writes or rewrites a page's claims, `verified:` when a pass reads the code again and the page is
still true, each with who did it (`claude-code/<model>`, `human:<id>`) and when. So a page that was
only re-checked reads differently from one that was rewritten; `lint` checks their shape. As OKF
0.3 says, a verification older than the last rewrite no longer counts: the page waits for the next
one. A reversed decision carries `status: deprecated` and `superseded_by:`, OKF's own pair, so an
OKF reader filtering to current knowledge follows it to the decision in force.

## Uninstall

```sh
wikipoke uninstall
```

Removes the skills and every hook, including wikipoke's entries in shared files. `wiki/` stays: it
is the project's knowledge.

## Where this comes from

The design is the wiki inside the widgetron repository, made repository-agnostic: the same three
verbs (after Andrej Karpathy's LLM-maintained wiki pattern), the same checks and the same page
contract. Version 0.1 on the `main` history took a different road, with the CLI as the writer
(planned batches, staged publication, a writer lock, a completeness seal). Agents ended up driving
the CLI instead of following the skills, and every real run surfaced new rules to add. This
version keeps the writing in the skills and the CLI read-only.

## Development

The CLI is TypeScript under `src/`, and it is read two different ways.

```sh
npm test         # node --test test/*.test.ts — runs the sources, no build first
npm run typecheck
npm run build    # tsc -> dist/, the ESM that actually ships, plus atlas's page, marked and clack
npm run link     # build, then `npm link`: the working copy becomes your global wikipoke
npm run unlink   # take it off the PATH again
```

**Releasing.** A version tag is the whole release. `npm version` bumps `package.json`, commits it
and tags the commit; pushing the tag runs `.github/workflows/release.yml`, which runs the same
checks as a pull request, publishes that commit to npm with provenance, and creates the GitHub
release with notes generated from the merged pull requests. Before tagging, run the end-to-end
check with an agent described in [`validation/`](validation/README.md) and commit its log entry:

```sh
npm version patch        # or minor: bumps, commits "0.3.2", tags v0.3.2
git push --follow-tags
```

A tag that does not match `package.json` publishes nothing. There is no npm token: npm trusts the
workflow itself (trusted publishing), configured once on npmjs.com for this repository and
`release.yml`.

Node runs a `.ts` file by stripping the types out of it, so during development there is nothing
to build and the tests exercise the same file you just edited. It refuses to do that for anything
under `node_modules/`, though, which is exactly where an installed wikipoke lives — so what ships
is compiled: `prepare` runs `tsc` on install, and `bin` points at `dist/bin/wikipoke.js`.

Two consequences for anyone editing `src/`: imports name the `.ts` file (`./lib.ts`; `tsc`
rewrites the specifier to `.js` when it emits), and only syntax that erases to nothing is allowed —
no `enum`, no `namespace`, no parameter properties. `erasableSyntaxOnly` in `tsconfig.json` fails
the check rather than letting one through.

atlas's page, in `src/atlas/web/`, is the exception: plain HTML, CSS and JavaScript the browser
runs as they are, which `scripts/build.ts` copies into `dist/` along with marked. `atlas.js` is
still type-checked, through its own `tsconfig.json`, against the snapshot's types.

`init`'s prompts reach `@clack/prompts` through one module, `src/lib/prompts.ts`, and nothing else
may import it. The build bundles that module with esbuild into `dist/lib/prompts.js`, writes the
licences of what went in beside it, and fails if any other file in `dist/` still imports `@clack/`:
that import would resolve on your machine and break every install.
