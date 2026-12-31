// Offline smoke for the generated client. HTTP integration is covered by smoke.sh.
import assert from "node:assert/strict";
import { createClient } from "../generated/treaty.js";

const base = "https://velqu.example.invalid";
const calls = [];
let reply;
const client = createClient(base, async (url, options) => {
  calls.push([url, options]);
  assert.ok(reply, "unexpected fetch call");
  return { ok: reply.status >= 200 && reply.status < 300, status: reply.status,
    json: async () => reply.body };
});

function assertError(message, status) {
  return error => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, message);
    assert.equal(error.status, status);
    return true;
  };
}

for (const [send, error] of [
  [() => client.echo({ name: "rizky", count: "x" }), "count: required number"],
  [() => client.echo({ name: "", count: 21 }), "name: required string"],
  [() => client.sum({ a: 1 }), "b: required number"],
]) {
  const before = calls.length;
  await assert.rejects(send, assertError(error));
  assert.equal(calls.length, before, "invalid requests must not call fetch");
}

const echoBody = { name: "rizky", count: 21 };
const sumBody = { a: 19, b: 23 };
for (const [send, method, path, body, response] of [
  [() => client.health(), "GET", "/health", undefined, { status: "ok", service: "velqu-blood" }],
  [() => client.echo(echoBody), "POST", "/echo", echoBody, { ...echoBody, doubled: 42 }],
  [() => client.sum(sumBody), "POST", "/sum", sumBody, { sum: 42 }],
]) {
  const before = calls.length;
  reply = { status: 200, body: response };
  const options = { method, headers: { "content-type": "application/json" } };
  if (body !== undefined) options.body = JSON.stringify(body);
  assert.deepEqual(await send(), response);
  assert.deepEqual(calls.slice(before), [[base + path, options]]);
}

for (const [send, body, error] of [
  [() => client.health(), { status: "ok", service: "" }, "response: service: required string"],
  [() => client.echo(echoBody), echoBody, "response: doubled: required number"],
  [() => client.sum(sumBody), { sum: "42" }, "response: sum: required number"],
]) {
  const before = calls.length;
  reply = { status: 200, body };
  await assert.rejects(send, assertError(error));
  assert.equal(calls.length, before + 1, "response validation must run after fetch");
}

reply = { status: 400, body: { error: "server rejected echo" } };
await assert.rejects(() => client.echo(echoBody), assertError("server rejected echo", 400));
console.log("treaty smoke ok: wire requests, pre-fetch rejections, response validation, HTTP errors");
