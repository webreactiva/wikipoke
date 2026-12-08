<!-- wikipoke:start · managed by wikipoke: `wikipoke hooks remove agents` takes this block out -->
## Code wiki

This repository keeps a code wiki in `{{WIKI}}/`, maintained with the skills in `.agents/skills/`:
`wikipoke-ingest` updates it, `wikipoke-query` answers from it, `wikipoke-lint` reviews it. At
the start of a session, run `sh {{WIKI}}/.wikipoke-hook.sh` and act on what it prints; it is silent
when the wiki is current. Before changing a file, `wikipoke pages <file>` names the pages that
document it and the decisions that constrain it.
<!-- wikipoke:end -->
