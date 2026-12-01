# Commit identity and GitHub contributions

Commits in this repository are authored as `Bilal Khan <bilalkhanten@outlook.com>`. That includes the scheduled
development runs, whose prompt sets the same email. `.mailmap` shows the older "Bilalkhanten" name as the same person.

## Why this matters

GitHub credits a commit to an account only when the commit's author email is a **verified email on that account**.
Otherwise the commit exists, but it has no linked user and does not appear on that user's contribution graph. Here
the commit email is the Outlook address, so it has to be added and verified under GitHub Settings, Emails, alongside
the primary address.

Other conditions for the profile graph: the commit is on the repository's default branch (this repo's default branch is
the working branch), the repository is not a fork, and the commit is recent enough.

## How to check that commits are linked

The repository commits endpoint is the reliable source. A `null` author means the commit is not linked to any account.

```bash
# the newest commits and the account each one is linked to
gh api "repos/Bilalkhanten/kube-triage/commits?per_page=5" \
  --jq '.[] | "\(.sha[0:7]) \(.commit.author.email) -> \(.author.login // "NOT LINKED")"'

# GitHub's own contributor count for the repository
gh api "repos/Bilalkhanten/kube-triage/contributors" --jq '.[] | "\(.login): \(.contributions)"'
```

The commit search index (`search/commits` with `author:`) updates more slowly and can keep reporting zero linked commits
for a while after the repository endpoints already show them as linked. The profile contribution graph is a third,
separate cache and can lag further behind.

## What happened here (December 2026)

Every commit initially carried an email that was not on the GitHub account, so none were linked and the graph was empty.
After the Outlook address was verified, the repository endpoints reported all commits as linked and listed the account as
the repository's sole contributor, while the search index still showed none.
