---
tags:
  - git
  - development
description: A curated set of git commands and snippets
variables:
  type:
    suggestions:
      - feat
      - fix
      - chore
      - docs
      - refactor
      - test
  scope:
    command: git log --all --format='%s' | sed -nE 's/^[[:alnum:]_-]+\(([^)]+)\)!?:.*/\1/p' | sort -u
  branch:
    command: git branch --format='%(refname:short)'
  remote:
    command: git remote
  path:
    default_value: .
  worktree:
    command: git worktree list --porcelain | awk '/^worktree / { sub(/^worktree /, ""); print }'
---

# Git

## show recent commits

Pick a commit count or type your own.

```bash
git log --oneline -n <@count:[5,10,25,50]>
```

## git log with bodies

Pick a commit count or type your own.

```bash
git log -n <@count:[5,10,25,50]>
```

## git commit a conventional commit

Commits with a `type(scope): subject` prefix. `type` offers a fixed suggestion list, and `scope` suggests scopes from commit history across all local branches and tags.

```bash
git commit -m "<@type>(<@scope>): <@subject>"
```

## list previously used conventional commit scopes

Lists all of the previously used scopes in git commit history. Remove the `--all` to search onnly the current branch.

```bash
git log --all --format='%s' | sed -nE 's/^[[:alnum:]_-]+\(([^)]+)\)!?:.*/\1/p' | sort -u
```

## amend latest commit title

```bash
git commit --amend -m "<@message>"
```

## list tracked files alongside changed ones

This will print every single tracked file in the repository prefixed with a status tag:

- H / C : Cached / Tracked (Unchanged)
- M : Unstaged modification
- R : Unstaged removal/deletion
- C : Unmerged / Conflict

```bash
git ls-files -t
```

## list all branches on a remote

Queries the selected remote directly, including branches you haven't fetched.

```bash
git ls-remote --heads <@remote> | cut -f2 | sed 's#^refs/heads/##'
```

## pull main without switching

Fetches `main` from the remote into the local `main` branch while staying on your current branch.

```bash
git fetch <@remote> main:main
```

## rebase onto branch's own first commit

Interactive rebase starting only from where this branch diverged from `<@base:?main>`, instead of onto `<@base:?main>`'s current tip. Lets you squash and reword your branch's commits without pulling in upstream changes that would cause conflicts.

```bash
git rebase -i "$(git merge-base <@base:?main> HEAD)"
```

## delete branch on remote and local

```bash
branch="<@branch:git branch --format='%(refname:short)'>"

git push "<@remote>" --delete "$branch"
git branch -D "$branch"
```

## delete local branches fully pushed to a remote

Deletes a local branch only if its same-named branch on the selected remote contains all its commits. Keeps `main`, `master`, checked-out branches, and branches with unpushed commits. Remote branches are untouched.

```bash
remote="<@remote>"
git fetch --prune "$remote" "+refs/heads/*:refs/remotes/$remote/*" &&
git for-each-ref --format='%(refname:strip=2)' refs/heads | while IFS= read -r branch; do
  case "$branch" in main|master|HEAD) continue ;; esac
  target="refs/remotes/$remote/$branch"
  git show-ref --verify --quiet "$target" || continue
  if git merge-base --is-ancestor "refs/heads/$branch" "$target"; then
    git branch -D -- "$branch"
  fi
done
```

## delete local branches except main or master

```bash
git switch main || git switch master
git branch --format='%(refname:short)' | grep -Ev '^(main|master)$' | xargs -r git branch -D
```

## delete all branches except for those that exist on the remote

```bash
git fetch --prune
git branch -vv | awk '/: gone]/{print $1 == "*" ? $2 : $1}' | xargs -r git branch -D
```

## enable git lfs

```bash
git lfs install
```

## track file type with git lfs

```bash
git lfs track "<@pattern>"
git add .gitattributes
```

## migrate existing history to git lfs by file type

Rewrites every local ref so matching files in old commits use Git LFS. Run from a clean working tree with a backup; publishing the result requires force-pushing rewritten refs and coordinating with collaborators.

```bash
git lfs migrate import --everything --include="<@pattern>"
```

## revert merge commit

Undo a merge commit while keeping the first parent, usually the branch you merged into. Be careful: reverting merges can affect future attempts to merge the same branch again.

```bash
git revert -m 1 <@merge_commit:git log --merges --format=%h --max-count=30>
```

## revert a commit range as one commit

Revert a contiguous range without committing each revert separately.

Note: `old..new` means commits after `old` up to and including `new`; it does not include `old`.

```bash
git revert --no-commit <@old_commit:git log --format=%h --max-count=30>..<@new_commit:git log --format=%h --max-count=30>
```

## show worktrees

```bash
git worktree list --verbose
```

## create worktree for branch

```bash
git worktree add "<@path:?../repo-worktree>" "<@branch:git branch --format='%(refname:short)' --sort=-committerdate>"
```

## move to worktree location

```bash
cd "<@worktree>"
```

## remove a worktree

```bash
git worktree remove "<@worktree>"
```
