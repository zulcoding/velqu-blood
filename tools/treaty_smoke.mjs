// Treaty client smoke against a live velqu-blood server.
// Usage: node tools/treaty_smoke.mjs [baseUrl]   (default http://127.0.0.1:18089)
// Asserts Treaty results equal raw fetch (curl-equivalent) results.
import { createClient } from "../generated/treaty.js";

const base = process.argv[2] || "http://127.0.0.1:18089";
const client = createClient(base);
let fail = 0;
function eq(name, a, b) {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  console.log(`${ok ? "ok  " : "FAIL"} treaty ${name} -> ${JSON.stringify(a)}`);
  if (!ok) { console.log(`     raw -> ${JSON.stringify(b)}`); fail = 1; }
}
async function raw(method, path, body) {
  const res = await fetch(base + path, {
    method, headers: {"content-type": "application/json"},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
}
eq("health", await client.health(), await raw("GET", "/health"));
eq("echo", await client.echo({name: "rizky", count: 21}),
   await raw("POST", "/echo", {name: "rizky", count: 21}));
eq("sum", await client.sum({a: 19, b: 23}),
   await raw("POST", "/sum", {a: 19, b: 23}));
try {
  await client.echo({name: "rizky", count: "x"});
  console.log("FAIL treaty echo-invalid should reject"); fail = 1;
} catch (e) {
  console.log(`ok   treaty echo-invalid rejects -> ${e.message}`);
}
try {
  await client.sum({a: 1});
  console.log("FAIL treaty sum-missing should reject"); fail = 1;
} catch (e) {
  console.log(`ok   treaty sum-missing rejects -> ${e.message}`);
}
process.exit(fail);
