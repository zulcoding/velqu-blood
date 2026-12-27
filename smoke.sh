#!/bin/bash
# Smoke for the pooled-sandbox velqu-blood binary (./velqu, port 18089).
# Covers contract routes plus state-leak reset and quarantine after
# handler throw / step-budget exhaustion. Exits nonzero on any mismatch.
# NOTE: leak/throw/spin cases need a test-hooks build:
#   python3 tools/codegen.py --test-hooks && blood build ... && bash smoke.sh
#   python3 tools/codegen.py   # restore default (hooks NOT shipped)
set -u
cd "$(dirname "$0")"
./velqu > /tmp/velqu-blood-smoke.log 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null' EXIT
sleep 1
FAIL=0
check() { # name expected_status expected_substr curl_args...
  local name="$1" want_status="$2" want_body="$3"; shift 3
  local out status
  out=$(curl -s -w $'\n%{http_code}' "$@")
  status="${out##*$'\n'}"
  if [ "$status" = "$want_status" ] && [[ "$out" == *"$want_body"* ]]; then
    echo "ok   $name -> $status $want_body"
  else
    echo "FAIL $name -> $status $out (want $want_status *$want_body*)"
    FAIL=1
  fi
}
B=http://127.0.0.1:18089
J='content-type: application/json'
check health          200 '"status":"ok"'        "$B/health"
check echo-valid      200 '"doubled":42'         -X POST -H "$J" -d '{"name":"rizky","count":21}' "$B/echo"
check echo-invalid    400 'count: required'      -X POST -H "$J" -d '{"name":"rizky","count":"x"}' "$B/echo"
check echo-missing    400 'name: required'       -X POST -H "$J" -d '{}' "$B/echo"
check echo-bad-json   400 'invalid json'         -X POST -H "$J" -d 'nope' "$B/echo"
check sum-valid       200 '"sum":42'             -X POST -H "$J" -d '{"a":19,"b":23}' "$B/sum"
check sum-missing     400 'b: required'          -X POST -H "$J" -d '{"a":1}' "$B/sum"
check sum-bad-json    400 'invalid json'         -X POST -H "$J" -d 'nope' "$B/sum"
check leak            200 '"doubled":14'         -X POST -H "$J" -d '{"name":"__leak__","count":7}' "$B/echo"
check check-after-leak 200 '"leaked":false'      -X POST -H "$J" -d '{"name":"__check__","count":1}' "$B/echo"
check echo-after-leak 200 '"doubled":42'         -X POST -H "$J" -d '{"name":"rizky","count":21}' "$B/echo"
check throw           500 'handler failed'       -X POST -H "$J" -d '{"name":"__throw__","count":1}' "$B/echo"
check echo-after-throw 200 '"doubled":42'        -X POST -H "$J" -d '{"name":"rizky","count":21}' "$B/echo"
check spin-budget     500 'handler failed'       -X POST -H "$J" -d '{"name":"__spin__","count":1}' "$B/echo"
check echo-after-spin 200 '"doubled":42'         -X POST -H "$J" -d '{"name":"rizky","count":21}' "$B/echo"
check not-found       404 'not found'            "$B/nope"
check method-na       405 'method not allowed'   "$B/echo"
check method-na-sum   405 'method not allowed'   "$B/sum"
check method-na-health 405 'method not allowed'  -X POST -H "$J" -d '{}' "$B/health"
exit $FAIL
