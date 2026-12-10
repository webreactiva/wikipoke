---
name: release
description: "Publish a new version of wikipoke to npm and GitHub: choose the version, bump it through a pull request with the release validation logged and the wiki reconciled, run the checks, tag the merge commit, watch the release workflow and put the release notes on top of the generated list. Asks before every public step. Use when: (1) the user invokes /release or $release, (2) the user says 'publish a version', 'release 0.6.0', 'cut a release', 'ship it to npm', 'publica la versión', 'saca una release', or the same in any language. Only for this repository; it is not shipped with wikipoke."
argument-hint: "[<version> | patch | minor]"
---

# release: publish wikipoke

A version tag `v<version>` pushed to GitHub runs `.github/workflows/release.yml`: the same checks
as CI, then `npm publish` (npm trusted publishing, no token), then a GitHub release with generated
notes. The tag is the one public, irreversible step: a version published to npm can never be
published again. Everything before it is preparation; everything after it is checking.

```
 1 where we are ──► 2 version ──► 3 bump PR ──► 4 checks on main ──► 5 notes
                                                                        │
         8 verify ◄── 7 notes on the release ◄── 6 tag (yes, then push) ◄┘
```

Ask the person, and wait for a yes, at three points: the version (step 2), the notes (step 5) and
the tag push (step 6). Talk to Daniel in Spanish; the notes and everything committed are English.

## 1. Where we are

```sh
git fetch origin --tags
git status --short                    # must be empty
last=$(git describe --tags --abbrev=0 origin/main)
node -p 'require("./package.json").version'
npm view wikipoke version
git log --oneline --first-parent "$last"..origin/main
```

- Nothing merged since `$last`: there is nothing to release. Say so and stop.
- `package.json` already holds a version with no tag and not on npm (the bump was merged and the
  tag never pushed): skip to step 4 with that version.
- A tag exists that npm does not have: the workflow failed. Read its run (step 6) before anything.

## 2. Choose the version

Read the pull requests merged since `$last`:

```sh
gh api "repos/webreactiva/wikipoke/compare/$last...main" --jq '.commits[].commit.message' | grep '^Merge pull request'
```

Before 1.0: **minor** when anything a user meets changes (a new command, flag, hook, skill
behaviour, a file written into their repository, output an agent parses, a new lint warning);
**patch** for fixes and wording only. Propose the version with the two or three changes that
decide it, and wait for the person's choice.

## 3. Bump through a pull request

`main` takes changes only through pull requests, and the bump is one change of its own, with no
issue: one branch, one pull request, as `AGENTS.md` says.

1. **The release validation.** `validation/README.md` asks for an end-to-end run with an agent
   before each release is tagged, logged as `validation/YYYY-MM-DD.md`. List the logs newer than
   `$last` (`git log --oneline "$last"..origin/main -- validation/`). If the changes since the last
   run reach the skills, hooks, `init` or `update`, and no log covers them, say so: the run is the
   person's call, and a skipped run is noted in the pull request.
2. `npm version <version> --no-git-tag-version`: it changes `package.json` and
   `package-lock.json`, and creates no tag.
3. **Reconcile the wiki**: `package.json` is a page's source, so the bump makes a page stale.
   Follow `wikipoke-ingest` (RECONCILE) until `node src/bin/wikipoke.ts check --strict` is clean.
4. Run what CI runs: `npm run typecheck`, `npm test`, `node src/bin/wikipoke.ts check`,
   `npm pack --dry-run`. Commit (`<version>` as the subject), push, and open the pull request with
   `.github/pull_request_template.md`. Merging is the person's.

## 4. Checks on `main`

Once the bump is merged, on a clean checkout of `origin/main`:

```sh
git checkout main && git pull --ff-only
test "$(node -p 'require("./package.json").version')" = "<version>"
npm ci && npm run typecheck && npm test && node src/bin/wikipoke.ts check --strict && npm pack --dry-run
```

The commit to tag is `git rev-parse origin/main`. Write it down in full: the tag goes on that
commit, not on whatever `HEAD` is later.

## 5. Release notes

The workflow writes a list of pull requests. Above it go notes for the people who use wikipoke:
what they must do after upgrading, then what is new. Write them from the pull requests since
`$last`, not from the commits.

- **Upgrading** first, only when there is something to do: a line in their wiki, a file `update`
  now writes, a check that now fails under `--strict`. Give the commands
  (`npm install -D wikipoke@latest`, `wikipoke update`) and what each one changes in their
  repository.
- **New**, one bullet per change a user meets, bold lead, plain words. No file names from `src/`.
- **Fixed**, if any.

Keep them in a file outside the repository and show them to the person before step 6.

## 6. Tag and push

This publishes to npm. Ask first, naming the version and the commit, and wait for a yes.

```sh
git tag v<version> <sha> && git push origin v<version>
```

If the push is refused (a sandbox or proxy that does not let tags through), stop: do not create the
tag another way, such as through the GitHub API. Give the person the two commands above, with the
version and the commit filled in, and continue from step 7 once they say it is pushed.

Then watch the run:

```sh
gh run list --workflow=release.yml --limit 1
gh run watch <id> --exit-status
```

- The check job fails: the commit does not pass CI. Nothing was published. Delete the tag
  (`git push origin :refs/tags/v<version>` and `git tag -d v<version>`, after a yes), fix
  through a pull request, and start again at step 4.
- `npm publish` fails on authentication: npm's trusted publisher for `wikipoke` must name this
  repository and `release.yml`. That is set on npmjs.com, by the person. Re-run the job after.
- The tag does not match `package.json`: the workflow refuses it on purpose. Delete the tag and
  check step 4.

## 7. Notes on the release

```sh
gh release view v<version> --json body -q .body > /tmp/generated.md
{ cat <notes-file>; printf '\n---\n\n'; cat /tmp/generated.md; } > /tmp/release.md
gh release edit v<version> --notes-file /tmp/release.md
```

## 8. Verify

```sh
npm view wikipoke version        # <version>
gh release view v<version> --json url -q .url
```

Tell the person the version, the release URL, and anything that went differently from this skill.
If a step here was wrong, propose the fix to this file through a pull request.
