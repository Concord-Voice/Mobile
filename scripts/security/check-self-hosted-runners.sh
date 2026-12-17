#!/usr/bin/env bash
# check-self-hosted-runners.sh — fail on non-allowlisted self-hosted runners.
#
# Walks .github/workflows/*.yml and checks every job's runs-on against
# scripts/security/self-hosted-runner-allowlist.txt. A spec is allowed iff
# every label in it appears in the allowlist. SuperCI labels (superci/...)
# count as self-hosted. A SuperCI route-job expression
# (fromJSON(needs.<job>.outputs.runs-on)...) is resolved through the
# referenced job, which must call the SuperCI route.yml pinned to a reviewed
# SHA (TRUSTED_ROUTE_SHAS); every label in its with.jobs block must be
# allowlisted. Non-ASCII runner labels fail. Each literal
# of a fork-fallback ternary (${{ cond && 'a' || 'b' }}) is checked.
#
# Exit codes:
#   0  — all runners pass (no self-hosted, or fully allowlisted).
#   1  — one or more self-hosted jobs have labels not in the allowlist, or a
#        runs-on value cannot be resolved and could name a self-hosted pool:
#        an expression mentioning superci, needs, format/join/fromJSON/toJSON,
#        an expression mixed with literal text or inside a list, or the
#        group:/labels: mapping form.
#   2  — one or more other runs-on: values are single plain expressions
#        (e.g. ${{ matrix.x }}) and cannot be statically verified. Warn-worthy.
# Labels are compared case-insensitively, as GitHub matches them.
#   10 — workflow enumeration/parsing failed (e.g. PyYAML missing); refuses
#        to report clean.
#
# Runbook: reference-documents/ci/supply-chain-defense.md. Spec: #715.

set -euo pipefail

# The required PR workflow supplies the protected-source policy path.
ALLOWLIST="${RUNNER_ALLOWLIST_PATH:-scripts/security/self-hosted-runner-allowlist.txt}"
WORKFLOWS_GLOB=".github/workflows"

load_allowlist() {
  [[ -f "$ALLOWLIST" ]] || { echo ""; return 0; }
  awk 'BEGIN{FS="#"} { gsub(/^[[:space:]]+|[[:space:]]+$/, "", $1); if ($1 != "") print tolower($1) }' "$ALLOWLIST"
}

enumerate_runs_on() {
  local wf
  for wf in "$WORKFLOWS_GLOB"/*.yml "$WORKFLOWS_GLOB"/*.yaml; do
    [[ -f "$wf" ]] || continue
    # The caller's `||` disables set -e here and the loop returns its last
    # command's status, so a parser failure must leave the function itself.
    python3 - "$wf" <<'PY' || return
import json, re, sys
try:
    import yaml
except ImportError:
    print("[ERROR] PyYAML not available for workflow parsing", file=sys.stderr)
    sys.exit(10)

path = sys.argv[1]
with open(path) as f:
    doc = yaml.safe_load(f)
if not isinstance(doc, dict):
    sys.exit(0)
jobs = doc.get("jobs") or {}
expr_re = re.compile(r"\$\{\{.*?\}\}")
# SuperCI route jobs must call the reusable route workflow pinned to a full SHA.
route_re = re.compile(r"^supercorp-ai/superci/\.github/workflows/route\.yml@([0-9a-f]{40})$")
# Reviewed route.yml commits. Any 40-hex pin is not enough: GitHub serves a
# fork's commit under the parent repository's path, so an unreviewed SHA
# could carry a route that emits arbitrary labels. Bumping SuperCI means
# adding its SHA here (this file is CODEOWNERS security-reviewed).
TRUSTED_ROUTE_SHAS = {
    "db8dfcc3f94f4b702d5aed6d6d5e8d4ca4a7c663",  # v0.25.0
}
# An unresolved expression only warns when it cannot plausibly name a SuperCI
# or job-output label; anything that could build or relay one fails closed.
risky_re = re.compile(r"superci|\bneeds\b|\b(?:format|join|fromjson|tojson)\s*\(", re.I)
# Fork fallback: ${{ <cond> && 'label' || 'label' }}
ternary_re = re.compile(r"^\$\{\{\s*[^'|\n]+?&&\s*'([^']*)'\s*\|\|\s*'([^']*)'\s*\}\}$")
# Route reference: ${{ fromJSON(needs.<job>.outputs.runs-on)['x'] }} or .x[...]
route_expr_re = re.compile(
    r"^\$\{\{\s*fromJSON\(\s*needs\.([A-Za-z0-9_-]+)\.outputs\.runs-on\s*\)"
    r"(?:\.[A-Za-z0-9_-]+|\[[^\]\n]*\])*\s*\}\}$")


def emit(job, payload):
    # Labels are compared after ASCII lowercasing; non-ASCII text could fold
    # differently on GitHub's side (e.g. U+017F long s), so it fails closed.
    if not (isinstance(payload, dict) and payload.get("expr")) and \
            not json.dumps(payload, ensure_ascii=False).isascii():
        payload = {"expr": True, "raw": json.dumps(payload, ensure_ascii=False),
                   "fail": True, "why": "non-ASCII runner label"}
    print(f"{path}\t{job}\t{json.dumps(payload)}")


def single_expr(raw):
    # Exactly one ${{ ... }} spanning the whole value, no literal text around it.
    return (raw.startswith("${{") and raw.endswith("}}")
            and raw.count("${{") == 1 and raw.count("}}") == 1)


def unresolved(job, raw, why="cannot statically verify", fail=None):
    if fail is None:
        fail = not single_expr(raw) or bool(risky_re.search(raw))
    emit(job, {"expr": True, "raw": raw, "fail": fail, "why": why})


def route_labels(name):
    """Labels from a SHA-pinned route job's with.jobs block, or an error string."""
    ref = jobs.get(name)
    if not isinstance(ref, dict):
        return f"needs.{name} is not a job in this workflow"
    pin = route_re.match(str(ref.get("uses", "")).strip())
    if not pin:
        return f"job {name} is not supercorp-ai/superci/.github/workflows/route.yml pinned to a 40-hex SHA"
    if pin.group(1) not in TRUSTED_ROUTE_SHAS:
        return f"job {name} pins route.yml to an unreviewed SHA {pin.group(1)}"
    block = (ref.get("with") or {}).get("jobs")
    if isinstance(block, str):
        try:
            block = yaml.safe_load(block)
        except yaml.YAMLError:
            block = None
    if not isinstance(block, dict) or not block:
        return f"job {name} has no parseable with.jobs block"
    labels = []
    for spec in block.values():
        if isinstance(spec, dict):
            spec = spec.get("runs-on")
        if not (isinstance(spec, str) and spec.strip()):
            return f"job {name} has a with.jobs entry without a runs-on label"
        if "${{" in spec:
            return f"job {name} has an expression in a with.jobs runs-on label"
        labels.append(spec.strip())
    return labels


for job_name, job in jobs.items():
    if not isinstance(job, dict):
        continue
    ro = job.get("runs-on")
    if ro is None:
        continue
    if isinstance(ro, list):
        if any("${{" in str(x) for x in ro):
            unresolved(job_name, json.dumps(ro), "expression inside a runs-on list", fail=True)
        else:
            emit(job_name, [str(x) for x in ro])
        continue
    if not isinstance(ro, str):
        # group:/labels: mappings can select self-hosted pools; not modelled.
        unresolved(job_name, json.dumps(ro, default=str), "runs-on mapping form", fail=True)
        continue
    raw = ro.strip()
    if not expr_re.search(raw):
        emit(job_name, ro)
        continue
    m = ternary_re.match(raw) if single_expr(raw) else None
    r = route_expr_re.match(raw) if single_expr(raw) else None
    if m:
        for i, lab in enumerate(m.groups()):
            emit(f"{job_name} (fallback {i + 1})", [lab])
    elif r:
        res = route_labels(r.group(1))
        if isinstance(res, str):
            unresolved(job_name, raw, res, fail=True)
        else:
            # Every route label must be allowlisted, whatever it looks like.
            for lab in res:
                emit(f"{job_name} (route: {lab})", {"route": [lab]})
    else:
        unresolved(job_name, raw)
PY
  done
}

main() {
  local allowlist
  allowlist=$(load_allowlist)

  local had_fail=0
  local had_expr=0

  # Run enumerate_runs_on into a temp file so we can check its exit code.
  # Process substitution (< <(...)) does NOT propagate child exit codes under
  # `set -e`, which would silently mask parser failures (e.g. missing PyYAML)
  # and cause the linter to report a false-clean result on workflows it can't
  # actually parse.
  local enum_output enum_rc=0
  enum_output=$(mktemp)
  # shellcheck disable=SC2064  # intentional: capture $enum_output at trap-set
  trap "rm -f $enum_output" EXIT
  enumerate_runs_on > "$enum_output" || enum_rc=$?
  if [[ $enum_rc -ne 0 ]]; then
    echo "[ERROR] runner-linter: workflow enumeration failed (rc=$enum_rc) — refusing to report clean" >&2
    exit 10
  fi

  while IFS=$'\t' read -r file job runs_on_json; do
    [[ -n "$file" ]] || continue

    if python3 -c '
import json, sys
v = json.loads(sys.argv[1])
sys.exit(0 if isinstance(v, dict) and v.get("expr") else 1)
' "$runs_on_json"; then
      local raw fail why
      raw=$(python3 -c 'import json, sys; print(json.loads(sys.argv[1])["raw"])' "$runs_on_json")
      fail=$(python3 -c 'import json, sys; print(int(json.loads(sys.argv[1]).get("fail", False)))' "$runs_on_json")
      why=$(python3 -c 'import json, sys; print(json.loads(sys.argv[1]).get("why", ""))' "$runs_on_json")
      if [[ "$fail" == 1 ]]; then
        echo "[FAIL] $file (job \"$job\"): SuperCI runs-on expression is unresolved ($why): $raw"
        had_fail=1
      else
        echo "[WARN] $file (job \"$job\"): runs-on is an expression, cannot statically verify: $raw"
        had_expr=1
      fi
      continue
    fi

    # GitHub matches runner labels case-insensitively, so compare lowercased.
    # Route-job labels ({"route": [...]}) are always checked.
    local labels
    labels=$(python3 -c '
import json, sys
v = json.loads(sys.argv[1])
if isinstance(v, str):
    labels = [v]
elif isinstance(v, list):
    labels = [str(x) for x in v]
elif isinstance(v, dict) and "route" in v:
    labels = ["<route>"] + [str(x) for x in v["route"]]
else:
    labels = []
for lab in labels:
    print(lab.lower())
' "$runs_on_json")

    if [[ "$(head -n1 <<< "$labels")" == "<route>" ]]; then
      labels=$(sed '1d' <<< "$labels")
    # SuperCI labels (superci/...) route to self-hosted runners too.
    elif ! grep -Fxq "self-hosted" <<< "$labels" && ! grep -q '^superci/' <<< "$labels"; then
      continue
    fi

    local missing
    missing=$(comm -23 <(echo "$labels" | sort -u) <(echo "$allowlist" | sort -u))
    if [[ -n "$missing" ]]; then
      local labels_pretty
      labels_pretty=$(echo "$labels" | tr '\n' ',' | sed 's/,$//')
      echo "[FAIL] $file (job \"$job\"): runs-on includes non-allowlisted self-hosted labels [$labels_pretty]; missing from allowlist: $(echo "$missing" | tr '\n' ',' | sed 's/,$//')"
      had_fail=1
    fi
  done < "$enum_output"

  if [[ $had_fail -eq 1 ]]; then
    exit 1
  fi
  if [[ $had_expr -eq 1 ]]; then
    exit 2
  fi
  exit 0
}

main "$@"
