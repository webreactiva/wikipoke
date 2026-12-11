# Project instructions

- Communicate with Daniel in Spanish.
- Write project documentation in English.
- The skills govern the wiki; the CLI measures it and shows it, and never writes in it. New
  behaviour goes into a skill or into `templates/CONVENTIONS.md` first. Add CLI code only for a
  check or a lookup that is deterministic and read-only (`check`, `key`, `pages`), or to
  `wikipoke atlas`, which reads the wiki and writes only outside it; never make full coverage a
  precondition for anything.
- Templates are plain files under `templates/`, copied as they are. Do not move them into strings.
- Every wiki wikipoke produces is an [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format)
  v0.3 bundle, and every change keeps it one (SPEC §11). Each `.md` other than `index.md` and
  `log.md` has frontmatter a strict YAML parser reads, with a non-empty `type`. `index.md` has no
  frontmatter but `okf_version: "0.3"` and, optionally, `title` and `description`. `log.md` is
  newest first, one `## YYYY-MM-DD` heading per day. wikipoke's own keys stay unprefixed (no
  `x-`), and its `sources:` keeps meaning code paths, not OKF's `{ resource }` maps: a decision.
  A change to the page template, `CONVENTIONS.md`, the index or the log checks these first, and
  lint warns about what it can.
- The CLI is TypeScript in `src/`: run straight from source in development (Node strips the types)
  and shipped compiled from `dist/`. Imports name the `.ts` file, and only erasable syntax is
  allowed — no `enum`, no `namespace`, no parameter properties. Run `npm run typecheck` and
  `npm test` before committing. CI runs the same commands on every pull request, on Node 22.18
  and 24, plus `node src/bin/wikipoke.ts check` and `npm pack --dry-run`: run them before pushing,
  not after.
- A pull request body follows `.github/pull_request_template.md`, including when it is opened
  with `gh pr create --body-file`, which skips the template.
- One issue, one branch, one pull request. To review several at once, merge their branches into a
  throwaway branch only to test them together: it is never merged and holds no changes of its own.
- Releases follow the project's `release` skill (`.agents/skills/release/`, copied as is to
  `.claude/skills/release/`). It is not shipped: keep it out of `templates/`.

<!-- wikipoke:start · managed by wikipoke: `wikipoke hooks remove agents` takes this block out -->
## Code wiki

This repository keeps a code wiki in `wiki/`, maintained with the skills in `.agents/skills/`:
`wikipoke-ingest` updates it, `wikipoke-query` answers from it, `wikipoke-lint` reviews it. At
the start of a session, run `sh wiki/.wikipoke-hook.sh` and act on what it prints; it is silent
when the wiki is current. Before changing a file, `wikipoke pages <file>` names the pages that
document it and the decisions that constrain it.
<!-- wikipoke:end -->
