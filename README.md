# bhool-chuk

> *Bhool chuk leni deni* ("errors and omissions excepted"), printed at the bottom of every Indian shop bill.
> Your codebase doesn't get that excuse.

**Catch the "changed it here, forgot it there" bugs before they're committed.** The CLI is called `lockstep`.

▶ **[Watch the 35-second demo, with sound](docs/demo.mp4)**

You add a status to the backend enum, and the frontend type, the label map and the API docs never hear about it.
You bump a constant in Go and forget the copy in the Python worker. You add a CLI flag and the README goes stale.
Linters can't see this because it spans files and languages. Tests only catch it if someone wrote one. Review catches it when the reviewer happens to remember.

`lockstep` lets you **link code that must change together**, in any language, and blocks commits (and PRs) that update one side and not the other. It also **reads your git history** to find links nobody wrote down.

![lockstep blocking a commit that changed the backend enum but not the frontend or docs](docs/demo.svg)

```bash
npm i -D bhool-chuk
npx bhool-chuk init       # writes lockstep.config.json + a commit-msg hook
```

Then commit as usual. Once installed, `lockstep`, `git lockstep` and `bhool-chuk` are the same command. With bare `npx`, always use `npx bhool-chuk …`, because the unrelated npm package `lockstep` would be fetched otherwise.

Zero dependencies. Node 18+. Works with any language and editor, and alongside husky, lefthook or pre-commit.

---

## 1. Link code with markers

Wrap the code in a `lockstep:begin <group>` / `lockstep:end <group>` comment pair. Every block with the same group name is linked, across any number of files and languages.

```python
# server/models/order.py
class OrderStatus(str, Enum):
    # lockstep:begin order-status
    PENDING = "pending"
    PAID = "paid"
    # lockstep:end order-status
```

```ts
// web/src/order.ts
// lockstep:begin order-status
export type OrderStatus = 'pending' | 'paid';
// lockstep:end order-status
```

```md
<!-- docs/orders.md -->
<!-- lockstep:begin order-status -->
| pending | created, not paid yet |
| paid    | payment captured      |
<!-- lockstep:end order-status -->
```

Change the inside of one block and leave another untouched, and the commit stops with a list of exactly which blocks are behind (file and line range).

- **Any comment style works:** `//` `#` `--` `;` `%` `/* */` `<!-- -->` `{/* */}` `(* *)`. The marker must be alone on its line, so strings and prose that mention it are never picked up.
- **Whole files:** `# lockstep:file api-schema` adds the entire file to a group. This suits a `schema.graphql` and its generated types, for example.
- **Only real edits count.** Changes outside blocks are ignored. Adding a new block to a group doesn't trigger it. Moving a block to another file is not treated as a change. Removing a block or deleting its file *does* count.
- Markers inside Markdown code fences are treated as documentation and ignored (that's how this README can show them).

## 2. Link paths with rules

For links that are about files rather than lines, add rules to `lockstep.config.json`:

```json
{
  "$schema": "https://unpkg.com/bhool-chuk/schema.json",
  "rules": [
    {
      "name": "migrations-need-schema-docs",
      "when": "db/migrations/**",
      "then": "docs/schema.md",
      "message": "Run `make schema-docs` and commit the result."
    },
    {
      "name": "components-have-tests",
      "when": "src/components/<name>/index.tsx",
      "then": "src/components/<name>/<name>.test.tsx",
      "unless": "src/components/legacy/**"
    },
    {
      "name": "openapi-client",
      "when": "api/openapi.yaml",
      "then": ["sdk/ts/src/generated/**", "sdk/python/generated/**"],
      "severity": "warn"
    }
  ]
}
```

`<name>` captures a path segment and reuses it in `then`, so a single rule covers every component, model or service. Globs support `**`, `*`, `?`, `{a,b}` and `[abc]`. A pattern without `/` matches the file name at any depth. `ifExists: true` enforces the rule only when a matching file already exists.

## 3. Let your git history tell you what's linked

```console
$ lockstep mine
lockstep mine · 435 commits · min 3 commits together, 70% confidence

  ██████████ 100%  plugins/kubectl/kubectl.plugin.zsh → plugins/kubectl/README.md
                  7 of 7 commits that touched kubectl.plugin.zsh also touched README.md
  …
```

(An excerpt of real output from [oh-my-zsh](https://github.com/ohmyzsh/ohmyzsh). Mining its 435 commits takes about 0.4s.)

`lockstep mine --write` turns these into warning rules in your config. Change `"severity"` to `"error"` for the ones you want enforced. Lockfiles, changelogs, snapshots and large sweeping commits are left out so they don't add noise.

During `lockstep check`, strong history couplings that aren't covered yet appear as **hints**. They never fail the check:

```
◆ history says these usually change together (hint only, not enforced)
    server/api.py → web/src/client.ts  7/7 commits, 100%
```

## 4. Ask before you edit

```console
$ lockstep related server/models/order.py
If you change server/models/order.py, also look at:
  order-status  (your block: lines 4-9)
    → docs/orders.md:3-9
    → web/src/order.ts:1-3
    → web/src/order.ts:6-10
  history  (how often they changed in the same commit)
    → server/serializers.py  ████████░░ 80% · 8/10 commits     (illustrative)
```

New to a codebase? This is the tribal knowledge nobody wrote down.

---

## Skipping on purpose

Sometimes only one side really should change. Say so in the commit message, and the reason stays in your history:

```
Fix typo in backend enum docstring

Lockstep-Skip: order-status
```

Other ways to skip: `Lockstep-Skip: all`, `[skip lockstep]` in the subject, `lockstep check --skip order-status`, `LOCKSTEP_SKIP=order-status`, or `LOCKSTEP_DISABLE=1 git commit …` to turn the hook off for one commit. The hook also steps aside during merges, cherry-picks and reverts.

## CI / pull requests

The hook protects each laptop and CI protects the main branch. With GitHub Actions:

```yaml
# .github/workflows/lockstep.yml
on: pull_request
jobs:
  lockstep:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: KinshukSS2/bhool-chuk@v1
```

Out-of-sync blocks show up as **inline annotations on the exact lines that were left behind**, and a summary table is written to the job page. In any other CI system:

```bash
npx bhool-chuk check --base origin/main            # exit code 1 when out of sync
npx bhool-chuk check --base origin/main --format json
```

`--base` compares against the merge-base, so unrelated changes on `main` never count against your branch. `Lockstep-Skip:` trailers in any commit on the branch are respected.

## Commands

<!-- lockstep:begin cli-commands -->
| Command | What it does |
| --- | --- |
| `lockstep check` | Check staged changes (or the working tree when nothing is staged). `--staged`, `--working`, `--base <ref> [--head <ref>]`, `--format pretty\|json\|github`, `--skip <names>`, `--no-hints`, `--verbose` |
| `lockstep list` | Every linked group and rule in the repo (`--json`) |
| `lockstep lint` | Broken markers, unclosed blocks, and lonely groups that are probably typos (`--json`) |
| `lockstep related <file>` | What else must change when `<file>` changes: blocks, rules and history (`--json`, `--no-history`) |
| `lockstep mine` | Learn co-change links from git history. `--write`, `--suggest`, `--json`, `--all`, `--min-support N`, `--min-confidence X`, `--lookback N` |
| `lockstep init` | Write `lockstep.config.json`, install the hook, and show what history suggests |
| `lockstep hook install \| uninstall` | Manage the `commit-msg` hook. Existing hooks are kept, and husky is detected |

Exit codes: `0` in lockstep · `1` out of lockstep · `2` usage or git error. Also runs as `git lockstep …`.
<!-- lockstep:end cli-commands -->

This table is linked to the CLI's `--help` text with lockstep markers, so lockstep keeps its own docs honest.

## Configuration

`lockstep.config.json`, `.lockstep.json`, or a `"lockstep"` key in `package.json`:

| Key | Default | Meaning |
| --- | --- | --- |
| `ignore` | `[]` | Globs lockstep never looks at |
| `rules` | `[]` | Path rules (see above) |
| `hints` | `{ "minSupport": 4, "minConfidence": 0.8, "max": 5 }` | History hints during `check`. Set to `false` to turn them off |
| `mine` | `{ "lookback": 1000, "minSupport": 3, "minConfidence": 0.7, "maxCommitSize": 25 }` | History mining. `mine.ignore` adds more globs to skip |

Mining results are cached in `.git/lockstep-cache.json`, keyed by `HEAD`.

## Using another hook manager?

Call the check from your `commit-msg` hook:

```bash
npx --no-install bhool-chuk check --staged --message-file "$1"
```

For lefthook: `commit-msg: { commands: { lockstep: { run: npx --no-install bhool-chuk check --staged --message-file {1} } } }`. For husky v9, `lockstep hook install` writes to `.husky/commit-msg` for you. It runs in `commit-msg` rather than `pre-commit` so it can read your `Lockstep-Skip:` trailer.

## How it works

1. `git diff -U0` gives the exact line ranges that changed (staged, working tree, or `merge-base..HEAD`).
2. `git grep` finds every marker in the snapshot being committed, so the whole repo is scanned in milliseconds without reading every file.
3. A block counts as changed when a hunk adds or removes lines inside it. The old version is scanned too, which is how removed and moved blocks are detected.
4. History mining counts how often each pair of files appears in the same commit: `confidence(A→B) = commits with both / commits with A`.

## Why not…

- **Tests?** They catch drift only if someone wrote a test that spans both sides, and there's rarely one for docs, configs or a second language.
- **Codegen / a single source of truth?** Use it where you can. lockstep is for everywhere you can't: docs, other languages, other repos' copies, and that one hand-written SQL view.
- **CODEOWNERS?** It decides who reviews, not what else needs to change.
- **Google's `LINT.IfChange`?** Same idea, but it lives in Google's internal tooling. lockstep is open, works in any language, and adds history mining on top.

## License

MIT
