#!/usr/bin/env bash
# Prints how CI on main stands for a commit: passed, running or failed.
#
#   main-ci-state.sh <commit>
#
# Only runs started by the push to main count. "failed" also covers a commit with no such
# run. Needs GH_TOKEN and GITHUB_REPOSITORY.
set -euo pipefail

sha="$1"
# Read the run conclusions directly because the status search index can lag.
runs="$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs" \
  -f branch=main -f event=push -f "head_sha=$sha")"
jq -r --arg sha "$sha" '
  [.workflow_runs[] | select(.head_sha == $sha and .head_branch == "main" and .event == "push")] as $runs
  | if any($runs[]; .status == "completed" and .conclusion == "success") then "passed"
    elif any($runs[]; .status != "completed") then "running"
    else "failed" end' <<< "$runs"
