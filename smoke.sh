#!/bin/bash
# Smoke for the pooled-sandbox velqu-blood binary (./velqu, port 18089).
# Check exact contract responses. Optionally test a separate --test-hooks build.
set -eu
if (( $# != 0 && $# != 2 )) || { (( $# == 2 )) && [[ $1 != --hook-bin || -z $2 ]]; }; then
  printf 'Usage: bash smoke.sh [--hook-bin PATH]\n' >&2
  exit 2
fi
cd "$(dirname "$0")"
hook_bin=${2:-}
if [[ -n "$hook_bin" ]]; then
  [[ "$hook_bin" == /* ]] || hook_bin=./$hook_bin
  if [[ ! -f "$hook_bin" || ! -x "$hook_bin" || "$hook_bin" -ef ./velqu ]]; then
    printf 'FAIL hook binary must be a separate executable\n' >&2
    exit 2
  fi
fi

tmp=$(mktemp -d)
pid=
phase=
B=http://127.0.0.1:18089
J='content-type: application/json'
health='{"status":"ok","service":"velqu-blood"}'
valid='{"name":"rizky","count":21}'
valid_reply='{"name":"rizky","count":21,"doubled":42}'

stop_server() {
  local rc=0 wait_status=0
  if [[ -n "$pid" ]]; then
    if ! kill "$pid" 2>/dev/null; then
      printf 'FAIL %s: server died before shutdown\n' "$phase" >&2
      rc=1
    fi
    wait "$pid" 2>/dev/null || wait_status=$?
    pid=
    if (( rc == 0 && wait_status != 0 && wait_status != 143 )); then
      printf 'FAIL %s: server exited with status %s\n' "$phase" "$wait_status" >&2
      rc=1
    fi
  fi
  return "$rc"
}
cleanup() {
  local rc=$?
  stop_server || rc=1
  rm -rf -- "$tmp"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

require_server() {
  if ! kill -0 "$pid" 2>/dev/null; then
    printf 'FAIL %s: server died\n' "$1" >&2
    return 1
  fi
}
start_server() {
  phase=$1
  shift
  "$@" > "$tmp/server.log" 2>&1 &
  pid=$!
  local attempt
  for ((attempt=0; attempt<30; attempt++)); do
    require_server "$phase startup" || return 1
    if curl --noproxy '*' --max-time 5 -fsS -o /dev/null "$B/health" 2>/dev/null; then
      require_server "$phase startup"
      return
    fi
    sleep 0.2
  done
  printf 'FAIL %s: server did not become ready\n' "$phase" >&2
  return 1
}
check() { # label expected_status expected_body curl_args...
  local label=$1 want_status=$2 want_body=$3 status
  shift 3
  require_server "$label" || return 1
  printf '%s' "$want_body" > "$tmp/expected"
  if ! status=$(curl --noproxy '*' --max-time 5 -sS -o "$tmp/body" -w '%{http_code}' "$@" 2>/dev/null); then
    printf 'FAIL %s: HTTP %s (curl failed)\n' "$label" "${status:-000}" >&2
    return 1
  fi
  require_server "$label" || return 1
  if [[ "$status" != "$want_status" ]] || ! cmp -s "$tmp/expected" "$tmp/body"; then
    printf 'FAIL %s: HTTP %s (expected %s with exact body)\n' "$label" "$status" "$want_status" >&2
    return 1
  fi
  printf 'ok   %s -> %s\n' "$label" "$status"
}
check_echo() { # label expected_status expected_body request_body
  check "$1" "$2" "$3" -H "$J" -d "$4" "$B/echo"
}

start_server default env -u VELQU_TEST_HOOKS ./velqu
check health           200 "$health" "$B/health"
check_echo echo-valid   200 "$valid_reply" "$valid"
check_echo echo-invalid 400 '{"error":"count: required number"}' '{"name":"rizky","count":"x"}'
check_echo echo-missing 400 '{"error":"name: required string"}' '{}'
check_echo echo-bad-json 400 '{"error":"invalid json"}' 'nope'
check sum-valid 200 '{"sum":42}' -H "$J" -d '{"a":19,"b":23}' "$B/sum"
check sum-missing 400 '{"error":"b: required number"}' -H "$J" -d '{"a":1}' "$B/sum"
check sum-bad-json 400 '{"error":"invalid json"}' -H "$J" -d 'nope' "$B/sum"
check_echo default-leak  200 '{"name":"__leak__","count":7,"doubled":14}' '{"name":"__leak__","count":7}'
check_echo default-check 200 '{"name":"__check__","count":1,"doubled":2}' '{"name":"__check__","count":1}'
check_echo default-spin  200 '{"name":"__spin__","count":1,"doubled":2}' '{"name":"__spin__","count":1}'
check_echo default-throw 200 '{"name":"__throw__","count":1,"doubled":2}' '{"name":"__throw__","count":1}'
check not-found        404 '{"error":"not found"}' "$B/nope"
check method-na-echo   405 '{"error":"method not allowed"}' "$B/echo"
check method-na-sum    405 '{"error":"method not allowed"}' "$B/sum"
check method-na-health 405 '{"error":"method not allowed"}' -H "$J" -d '{}' "$B/health"
stop_server

if [[ -z "$hook_bin" ]]; then
  exit 0
fi

# A hook-enabled artifact must refuse to start without the runtime opt-in.
status=0
timeout -k 1s 5s env -u VELQU_TEST_HOOKS "$hook_bin" > "$tmp/hook-refusal.log" 2>&1 || status=$?
if [[ "$status" != 1 ]] || ! grep -Fxq 'test-hook build requires VELQU_TEST_HOOKS=1; use default codegen for normal service' "$tmp/hook-refusal.log"; then
  printf 'FAIL hook build without opt-in: expected refusal diagnostic and exit 1, got exit %s\n' "$status" >&2
  exit 1
fi
printf 'ok   hook build refuses startup without opt-in\n'
start_server test-hooks env VELQU_TEST_HOOKS=1 "$hook_bin"
check health-hooks         200 "$health" "$B/health"
check_echo leak            200 '{"name":"__leak__","count":7,"doubled":14}' '{"name":"__leak__","count":7}'
check_echo check-after-leak 200 '{"name":"__check__","count":1,"doubled":2,"leaked":false}' '{"name":"__check__","count":1}'
check_echo echo-after-leak  200 "$valid_reply" "$valid"
check_echo throw            500 '{"error":"handler failed"}' '{"name":"__throw__","count":1}'
check_echo echo-after-throw 200 "$valid_reply" "$valid"
check_echo spin-budget      500 '{"error":"handler failed"}' '{"name":"__spin__","count":1}'
check_echo echo-after-spin  200 "$valid_reply" "$valid"
stop_server
