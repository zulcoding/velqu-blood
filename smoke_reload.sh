#!/bin/sh
# Hot-reload proof (container): VELQU_SHARDS=2, handler from file.
# v1 doubled=*2 -> v2 tripled (*3, service marker) -> broken syntax ->
# load-time throw -> rollback v1. After each accepted change, 20 fresh
# connections must ALL answer the new version (both shards converged).
set -u
cd "$(dirname "$0")"
TMP=$(mktemp -d)
cp generated/handler.js "$TMP/handler.js"
VELQU_SHARDS=2 VELQU_HANDLER_FILE="$TMP/handler.js" ./velqu >"$TMP/log" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null; rm -rf "$TMP"' EXIT
sleep 0.5

echo_req() { curl -s -m 3 -H 'content-type: application/json' -d '{"name":"a","count":10}' http://127.0.0.1:18089/echo; }
health_req() { curl -s -m 3 http://127.0.0.1:18089/health; }

# wait until N fresh connections all contain $1 (echo body), max ~5s
wait_echo() {
  i=0
  while [ $i -lt 50 ]; do
    ok=0; j=0
    while [ $j -lt 20 ]; do
      case "$(echo_req)" in *"$1"*) ok=$((ok+1));; esac
      j=$((j+1))
    done
    if [ $ok -eq 20 ]; then echo "converged 20/20: $1"; return 0; fi
    i=$((i+1)); sleep 0.1
  done
  echo "FAIL converge: $1 (last ok=$ok/20)"; return 1
}

fail=0
echo "== v1 from file (doubled=20) =="
wait_echo '"doubled":20' || fail=1
health_req; echo

echo "== v2 tripled + marker =="
sed 's/data.count \* 2/data.count * 3/; s/service: "velqu-blood"/service: "velqu-blood-v2"/' generated/handler.js > "$TMP/handler.js.new"
mv "$TMP/handler.js.new" "$TMP/handler.js"
T0=$(date +%s%N)
wait_echo '"doubled":30' || fail=1
T1=$(date +%s%N); echo "v2 visible after $(( (T1-T0)/1000000 ))ms (incl 20-conn check)"
health_req; echo

echo "== broken syntax: v2 keeps serving =="
printf 'this is not javascript {{{\n' > "$TMP/handler.js.new"; mv "$TMP/handler.js.new" "$TMP/handler.js"
sleep 0.4
wait_echo '"doubled":30' || fail=1

echo "== load-time throw: v2 keeps serving =="
printf 'throw new Error("boom at load");\n' > "$TMP/handler.js.new"; mv "$TMP/handler.js.new" "$TMP/handler.js"
sleep 0.4
wait_echo '"doubled":30' || fail=1

echo "== probe-failing handler (wrong health): v2 keeps serving =="
sed 's/status: "ok"/status: "bad"/' generated/handler.js > "$TMP/handler.js.new"
mv "$TMP/handler.js.new" "$TMP/handler.js"
sleep 0.4
wait_echo '"doubled":30' || fail=1

echo "== rollback v1 =="
cp generated/handler.js "$TMP/handler.js.new"; mv "$TMP/handler.js.new" "$TMP/handler.js"
wait_echo '"doubled":20' || fail=1
health_req; echo

echo "== server log =="
cat "$TMP/log"
[ $fail -eq 0 ] && echo "RELOAD SMOKE PASS" || echo "RELOAD SMOKE FAIL"
exit $fail
