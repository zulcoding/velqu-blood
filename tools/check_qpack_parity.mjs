// QPack parity oracle: JSON vs QPack against a live velqu-blood server,
// plus local codec round-trip, size comparison and deterministic decoder
// fuzz. Usage: node tools/check_qpack_parity.mjs [baseUrl]
// Exits nonzero on any mismatch.
import {
  qpackEncodeBody, qpackDecodeBody, qpackEncodeResponse,
  qpackDecodeResponse, qpackDecodeError, qpEncodeFields,
} from "../generated/qpack.js";
import { createClient } from "../generated/treaty.js";

const base = process.argv[2] || "http://127.0.0.1:18089";
let fail = 0;
function ok(name, cond, extra = "") {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${extra ? " -> " + extra : ""}`);
  if (!cond) fail = 1;
}
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

async function jsonCall(method, path, rawBody) {
  const res = await fetch(base + path, {
    method, headers: {"content-type": "application/json"},
    body: rawBody,
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return {status: res.status, data, bytes: rawBody ? rawBody.length : 0,
          respBytes: text.length, ctype: res.headers.get("content-type")};
}
async function qpackCall(method, path, bytes) {
  const res = await fetch(base + path, {
    method,
    headers: {"content-type": "application/x-qpack",
              "accept": "application/x-qpack"},
    body: bytes === undefined ? undefined : new Uint8Array(bytes),
  });
  const buf = Array.from(new Uint8Array(await res.arrayBuffer()));
  return {status: res.status, buf, bytes: bytes ? bytes.length : 0,
          respBytes: buf.length, ctype: res.headers.get("content-type")};
}
function qdata(route, r) {
  return r.status === 200 ? qpackDecodeResponse(route, r.buf)
                          : qpackDecodeError(r.buf);
}

// --- corpus: same case over JSON and QPack must agree -------------------
const corpus = [
  // name, route, method, path, jsonRaw, qpackBytes, wantStatus
  ["echo-valid", "echo", "POST", "/echo",
    '{"name":"rizky","count":21}',
    qpackEncodeBody("echo", {name: "rizky", count: 21}), 200],
  ["echo-unicode-neg", "echo", "POST", "/echo",
    JSON.stringify({name: "héllo→𝄞", count: -3}),
    qpackEncodeBody("echo", {name: "héllo→𝄞", count: -3}), 200],
  ["sum-valid", "sum", "POST", "/sum",
    '{"a":19,"b":23}', qpackEncodeBody("sum", {a: 19, b: 23}), 200],
  ["sum-fractional", "sum", "POST", "/sum",
    '{"a":1.5,"b":-2.25}', qpackEncodeBody("sum", {a: 1.5, b: -2.25}), 200],
  ["echo-missing", "echo", "POST", "/echo",
    '{}', [], 400],
  ["sum-missing", "sum", "POST", "/sum",
    '{"a":1}', qpackEncodeBody("sum", {a: 1}), 400],
  ["echo-wrong-type", "echo", "POST", "/echo",
    '{"name":"rizky","count":"x"}',
    // count (field 1) as length-prefixed "x": not a decimal -> validation
    [0x02, 0x05, 0x72, 0x69, 0x7a, 0x6b, 0x79, 0x0a, 0x01, 0x78], 400],
  ["echo-unknown-field", "echo", "POST", "/echo",
    '{"name":"rizky","count":21,"extra":1}',
    [...qpackEncodeBody("echo", {name: "rizky", count: 21}), 0x50, 0x2a], 200],
  ["echo-duplicate-field", "echo", "POST", "/echo",
    '{"name":"first","name":"rizky","count":21}',
    [...qpackEncodeBody("echo", {name: "first", count: 21}),
     ...qpEncodeFields([["name", "string"]], {name: "rizky"})], 200],
];
for (const [name, route, method, path, jsonRaw, qpBytes, want] of corpus) {
  const j = await jsonCall(method, path, jsonRaw);
  const q = await qpackCall(method, path, qpBytes);
  const qd = qdata(route, q);
  const samePayload = want === 200 ? eq(j.data, qd)
                                   : j.data.error === qd.error;
  ok(`parity ${name}`, j.status === want && q.status === want && samePayload,
     `json ${j.status} ${JSON.stringify(j.data)} | qpack ${q.status} ${JSON.stringify(qd)}`);
  console.log(`     sizes req json=${j.bytes}B qpack=${q.bytes}B ` +
              `resp json=${j.respBytes}B qpack=${q.respBytes}B`);
}
// health: bodyless, QPack response via content-type switch
{
  const j = await jsonCall("GET", "/health");
  const q = await qpackCall("GET", "/health");
  ok("parity health", j.status === 200 && q.status === 200 &&
     eq(j.data, qpackDecodeResponse("health", q.buf)) &&
     (q.ctype || "").includes("application/x-qpack"),
     `qpack ctype=${q.ctype} resp json=${j.respBytes}B qpack=${q.respBytes}B`);
}
// malformed inputs: status parity, format-specific message
{
  const j = await jsonCall("POST", "/echo", "nope");
  const q = await qpackCall("POST", "/echo", [0x02, 0x05, 0x72]); // truncated
  ok("parity malformed", j.status === 400 && q.status === 400 &&
     j.data.error === "invalid json" &&
     qpackDecodeError(q.buf).error === "invalid qpack",
     `json=${j.data.error} qpack=${qpackDecodeError(q.buf).error}`);
  const w = await qpackCall("POST", "/echo", [0x03, 0x00]); // wire type 3
  ok("qpack unknown wire type 400", w.status === 400 &&
     qpackDecodeError(w.buf).error === "invalid qpack");
  const t = await qpackCall("POST", "/echo",
    [...qpackEncodeBody("echo", {name: "rizky", count: 21}), 0x80]);
  ok("qpack trailing truncated varint 400", t.status === 400);
}
// routing parity under QPack content-type
{
  const m = await qpackCall("GET", "/echo");
  const n = await qpackCall("POST", "/nope", []);
  ok("qpack 405/404", m.status === 405 && n.status === 404,
     `405=${m.status} 404=${n.status}`);
}
// Treaty QPack client == Treaty JSON client
{
  const cj = createClient(base);
  const cq = createClient(base, undefined, {qpack: true});
  ok("treaty qpack health", eq(await cq.health(), await cj.health()));
  ok("treaty qpack echo", eq(await cq.echo({name: "rizky", count: 21}),
                             await cj.echo({name: "rizky", count: 21})));
  ok("treaty qpack sum", eq(await cq.sum({a: 19, b: 23}),
                            await cj.sum({a: 19, b: 23})));
}
// local round-trip every route body/response
for (const [route, body, resp] of [
  ["echo", {name: "rizky", count: 21}, {name: "rizky", count: 21, doubled: 42}],
  ["sum", {a: 1.5, b: -2.25}, {sum: -0.75}],
  ["health", {}, {status: "ok", service: "velqu-blood"}],
]) {
  ok(`roundtrip ${route}`,
     eq(qpackDecodeBody(route, qpackEncodeBody(route, body)), body) &&
     eq(qpackDecodeResponse(route, qpackEncodeResponse(route, resp)), resp));
}
// deterministic decoder fuzz: mutated/random bytes must decode or throw a
// clean invalid-qpack/validation error — never crash or hang.
{
  let seed = 0x5eed1234;
  const rnd = () => { // mulberry32
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const valid = qpackEncodeBody("echo", {name: "rizky", count: 21});
  let decoded = 0, cleanErrors = 0, bad = 0;
  for (let i = 0; i < 2000; i++) {
    let bytes;
    if (i % 2 === 0) { // mutate valid
      bytes = valid.slice();
      const n = 1 + Math.floor(rnd() * 3);
      for (let k = 0; k < n; k++) {
        bytes[Math.floor(rnd() * bytes.length)] = Math.floor(rnd() * 256);
      }
      if (rnd() < 0.3) bytes = bytes.slice(0, Math.floor(rnd() * bytes.length));
    } else { // random
      bytes = Array.from({length: Math.floor(rnd() * 24)},
                         () => Math.floor(rnd() * 256));
    }
    try {
      qpackDecodeBody(i % 4 < 2 ? "echo" : "sum", bytes);
      decoded++;
    } catch (e) {
      if (/^(invalid qpack|validation:)/.test(e.message)) cleanErrors++;
      else { bad++; console.log("FAIL fuzz unclean error", e.message, bytes); }
    }
  }
  ok("decoder fuzz 2000", bad === 0,
     `decoded=${decoded} cleanErrors=${cleanErrors} bad=${bad}`);
  // live fuzz: server must answer 200/400 and stay up
  let liveBad = 0;
  for (let i = 0; i < 50; i++) {
    const bytes = Array.from({length: Math.floor(rnd() * 24)},
                             () => Math.floor(rnd() * 256));
    const r = await qpackCall("POST", "/echo", bytes);
    if (r.status !== 200 && r.status !== 400) liveBad++;
  }
  const h = await jsonCall("GET", "/health");
  ok("live fuzz 50 + health after", liveBad === 0 && h.status === 200,
     `bad=${liveBad} health=${h.status}`);
}
console.log(fail ? "QPACK PARITY FAIL" : "qpack parity ok");
process.exit(fail);
