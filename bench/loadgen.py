#!/usr/bin/env python3
"""Keep-alive loadgen for velqu-blood bench. Same-box caveat applies.

Usage: loadgen.py <host:port> <METHOD> <path> <body|-> <n> <concurrency> <expect_status> <expect_substr>
Prints one JSON line: rps, p50/p95/p99/max/mean ms, errors.
"""
import concurrent.futures, http.client, json, statistics, sys, time

def worker(hostport, method, path, body, count, expect_status, expect_substr):
    host, port = hostport.rsplit(":", 1)
    conn = http.client.HTTPConnection(host, int(port), timeout=30)
    lat, errors = [], 0
    headers = {"content-type": "application/json"} if body else {}
    for _ in range(count):
        t0 = time.perf_counter()
        try:
            conn.request(method, path, body=body, headers=headers)
            r = conn.getresponse()
            data = r.read()
            if r.status != expect_status or expect_substr.encode() not in data:
                errors += 1
        except Exception:
            errors += 1
            conn = http.client.HTTPConnection(host, int(port), timeout=30)
        lat.append((time.perf_counter() - t0) * 1000)
    conn.close()
    return lat, errors

def pct(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(len(xs) * p / 100))]

if __name__ == "__main__":
    hostport, method, path, body, n, c, status, substr = sys.argv[1:9]
    n, c, status = int(n), int(c), int(status)
    body = None if body == "-" else body.encode()
    per = [n // c + (1 if i < n % c else 0) for i in range(c)]
    t0 = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(c) as ex:
        results = list(ex.map(lambda k: worker(hostport, method, path, body, k, status, substr), per))
    wall = time.perf_counter() - t0
    lat = [x for l, _ in results for x in l]
    errors = sum(e for _, e in results)
    print(json.dumps({
        "target": hostport, "method": method, "path": path, "n": n, "concurrency": c,
        "rps": round(n / wall, 1), "p50_ms": round(pct(lat, 50), 3),
        "p95_ms": round(pct(lat, 95), 3), "p99_ms": round(pct(lat, 99), 3),
        "max_ms": round(max(lat), 3), "mean_ms": round(statistics.mean(lat), 3),
        "errors": errors}))
