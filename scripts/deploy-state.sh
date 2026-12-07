#!/usr/bin/env bash
# Production state is a GitHub Deployment receipt written after the VPS health gates.
# Use the same task and environment for writes, the deployment guard and rollback.
set -euo pipefail

repo="repos/${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
task="record-production-release"
api="$repo/deployments"

is_sha() { [[ ${1:-} =~ ^[0-9a-f]{40}$ ]]; }

latest() {
  gh api "$api?environment=production&task=$task&per_page=1" | jq -ce '
    if length == 0 then {}
    else .[0] | {id, current: .sha, previous: .payload.previous}
      | select((.id | type == "number") and (.current | test("^[0-9a-f]{40}$"))
        and (.previous == "" or (.previous | test("^[0-9a-f]{40}$"))))
    end'
}

completed() {
  # Other deployments in the production environment can mark this one inactive.
  # A success in its history still proves that this receipt was completed.
  gh api "$api/$1/statuses?per_page=100" --paginate --slurp |
    jq -r 'any(.[][]; .state == "success")'
}

legacy_sha() {
  gh api "$repo/git/ref/tags/deployed/$1" --jq 'select(.object.type == "commit") | .object.sha' 2>/dev/null || true
}

case "${1:-}" in
  get)
    case "${2:-}" in current|previous|pair) ;; *) exit 2 ;; esac
    record=$(latest)
    id=$(jq -r '.id // empty' <<< "$record")
    if [[ -z "$id" ]]; then exit 0; fi
    status=$(completed "$id")
    if [[ "$status" != true ]]; then exit 0; fi
    if [[ $2 == pair ]]; then
      jq -c '{current,previous}' <<< "$record"
    else
      jq -r --arg key "$2" '.[$key]' <<< "$record"
    fi
    ;;
  record)
    new=${2:-}
    live_before=${3:-}
    is_sha "$new" || { echo "Invalid target SHA" >&2; exit 2; }
    [[ -z "$live_before" ]] || is_sha "$live_before" || { echo "Invalid pre-deploy SHA" >&2; exit 2; }
    record=$(latest)
    id=$(jq -r '.id // empty' <<< "$record")
    old=$(jq -r '.current // empty' <<< "$record")
    recorded_previous=$(jq -r '.previous // empty' <<< "$record")
    previous=$recorded_previous
    if [[ -n "$live_before" && "$live_before" != "$new" ]]; then
      previous=$live_before
    elif [[ -n "$old" && "$old" != "$new" ]]; then
      previous=$old
    elif [[ -z "$id" ]]; then
      # Migration only, e.g. a rerun with the target already serving on the VPS.
      previous=$(legacy_sha current)
      if [[ "$previous" == "$new" ]]; then previous=$(legacy_sha previous); fi
      if ! is_sha "$previous" || [[ "$previous" == "$new" ]]; then previous=""; fi
    fi

    if [[ "$old" != "$new" || "$recorded_previous" != "$previous" ]]; then
      # This describes a rollout that already passed its checks. Pin the exact
      # commit, including for explicit rollbacks, regardless of current main.
      body=$(jq -n --arg ref "$new" --arg task "$task" --arg previous "$previous" \
        '{ref:$ref, task:$task, environment:"production", auto_merge:false, required_contexts:[],
          production_environment:true, payload:{previous:$previous}}')
      id=$(gh api -X POST "$api" --input - <<< "$body" |
        jq -er --arg sha "$new" 'select(.sha == $sha) | .id | numbers')
    else
      status=$(completed "$id")
      if [[ "$status" == true ]]; then exit 0; fi
    fi
    gh api -X POST "$api/$id/statuses" -f state=success -F auto_inactive=false \
      -f description='Verified on the production VPS' | jq -e '.state == "success"' >/dev/null
    echo "Production SHA $new (previous: ${previous:-none})"
    ;;
  *) echo "usage: $0 get current|previous|pair | record <sha> [pre-deploy sha]" >&2; exit 2 ;;
esac
