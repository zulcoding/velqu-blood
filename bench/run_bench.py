#!/usr/bin/env python3
"""Orchestrate one side of the velqu-blood bench on the bench box.

Usage: run_bench.py <label> <binary> <port> [env KEY=VAL ...]
Cold start x5 (spawn -> first GET /health 200), RSS idle/after-load,
loadgen health/echo-valid/echo-invalid at c1/c10/c50, A/A repeat echo c10.
Prints JSON lines. Server binds 127.0.0.1:<port> (velqu-blood fixed 18089;
rust fixture takes PORT env).
"""
import json, os, signal, subprocess, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
LOADGEN = os.path.join(HERE, "loadgen.py")
VALID = '{"name":"rizky","count":21}'
INVALID = '{"name":"rizky","count":"x"}'

def rss_kb(pid):
    try:
        with open(f"/proc/{pid}/status") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1])
    except FileNotFoundError:
        pass
    return None

def wait_health(port, timeout=10.0):
    t0 = time.perf_counter()
    while time.perf_counter() - t0 < timeout:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1) as r:
                if r.status == 200:
                    r.read()
                    return (time.perf_counter() - t0) * 1000
        except Exception:
            time.sleep(0.002)
    return None

def start(binary, port, extra_env):
    env = dict(os.environ, **extra_env)
    return subprocess.Popen([binary], env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

def loadgen(port, method, path, body, n, c, status, substr):
    out = subprocess.run(
        [sys.executable, LOADGEN, f"127.0.0.1:{port}", method, path, body,
         str(n), str(c), str(status), substr],
        capture_output=True, text=True, timeout=600)
    return json.loads(out.stdout.strip().splitlines()[-1])

def main():
    label, binary, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
    extra_env = dict(kv.split("=", 1) for kv in sys.argv[4:])
    print(json.dumps({"label": label, "binary": binary,
                      "binary_bytes": os.path.getsize(binary)}), flush=True)
    cold = []
    for _ in range(5):
        p = start(binary, port, extra_env)
        ms = wait_health(port)
        cold.append(round(ms, 2) if ms else None)
        p.send_signal(signal.SIGTERM)
        try:
            p.wait(timeout=5)
        except subprocess.TimeoutExpired:
            p.kill(); p.wait()
        time.sleep(0.2)
    print(json.dumps({"label": label, "cold_start_ms": cold}), flush=True)

    p = start(binary, port, extra_env)
    first = wait_health(port)
    # First-handler latency: first POST /echo after cold start.
    t0 = time.perf_counter()
    req = urllib.request.Request(f"http://127.0.0.1:{port}/echo",
                                 data=VALID.encode(),
                                 headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=5) as r:
        first_echo_body = r.read().decode()
    first_echo_ms = (time.perf_counter() - t0) * 1000
    print(json.dumps({"label": label, "first_health_ms": round(first, 2),
                      "first_echo_ms": round(first_echo_ms, 2),
                      "first_echo_body": first_echo_body,
                      "rss_idle_kb": rss_kb(p.pid)}), flush=True)
    # Warmup.
    loadgen(port, "POST", "/echo", VALID, 200, 5, 200, "doubled")
    plan = [("GET", "/health", "-", 200, "ok"),
            ("POST", "/echo", VALID, 200, "doubled"),
            ("POST", "/echo", INVALID, 400, "error")]
    for method, path, body, status, substr in plan:
        for c, n in [(1, 2000), (10, 5000), (50, 5000)]:
            res = loadgen(port, method, path, body, n, c, status, substr)
            res["label"] = label
            print(json.dumps(res), flush=True)
    # A/A repeat of the headline cell.
    res = loadgen(port, "POST", "/echo", VALID, 5000, 10, 200, "doubled")
    res["label"] = label; res["aa_repeat"] = True
    print(json.dumps(res), flush=True)
    print(json.dumps({"label": label, "rss_after_load_kb": rss_kb(p.pid)}), flush=True)
    p.send_signal(signal.SIGTERM)
    try:
        p.wait(timeout=5)
    except subprocess.TimeoutExpired:
        p.kill(); p.wait()

if __name__ == "__main__":
    main()
