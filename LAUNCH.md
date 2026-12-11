# Launch kit

Image for the first post: `docs/demo.png` (a real run of `examples/demo.sh`, regenerated with `bash scripts/render-demo.sh`).

Replace `https://github.com/KinshukSS2/bhool-chuk` (and `<owner>` in README.md) once the repository is pushed.

## Single post

```text
I built bhool-chuk 🧾: a git hook for "changed it here, forgot it there" bugs.

Link code across files and languages with a comment. Edit one side, forget the other → commit blocked, exact lines shown.

It also learns hidden links from git history.

https://github.com/KinshukSS2/bhool-chuk
```

(273 chars on X, counting the link as 23.)

## Thread

**1/6** (266 chars)

```text
I built bhool-chuk 🧾: a git hook for "changed it here, forgot it there" bugs.

Link code across files and languages with one comment. Change one side, forget the other → commit blocked, exact lines shown.

It also mines your git history for links nobody wrote down.
```

**2/6** (254 chars)

```text
Example: you add REFUNDED to the backend OrderStatus enum.

The TypeScript type, the label map and the docs table never hear about it. Tests pass. Review misses it.

lockstep: "order-status: 1 of 4 blocks changed, 3 left behind", with file:line for each.
```

**3/6** (249 chars)

```text
Works in any comment style:
// lockstep:begin order-status
# lockstep:begin order-status
<!-- lockstep:begin order-status -->

Or path rules with captures:
when src/components/<name>/index.tsx changes, src/components/<name>/<name>.test.tsx must too.
```

**4/6** (240 chars)

```text
`lockstep mine` reads git log and finds files that always change together.

On oh-my-zsh: 7 of 7 commits that touched kubectl.plugin.zsh also touched its README. 435 commits mined in 0.4s.

Uncovered links show up as hints while you commit.
```

**5/6** (210 chars)

```text
One-sided change on purpose? Add "Lockstep-Skip: order-status" to the commit message, and the decision stays in your history.

In CI, the GitHub Action annotates the exact lines that were left behind in the PR.
```

**6/6** (204 chars)

```text
"Bhool chuk leni deni" is printed on every Indian shop bill. Your codebase doesn't get that excuse.

Zero dependencies. Any language. MIT.

npm i -D bhool-chuk
npx bhool-chuk init

https://github.com/KinshukSS2/bhool-chuk
```
