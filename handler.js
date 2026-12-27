// Velqu handler (BloodJS), embedded in main.blood as HANDLER_JS.
// Contract validation + echo. Input: globalThis.__body (raw request body).
// Output: JSON string; {"error":...} => host maps to 400, else 200.
function handleEcho(raw) {
  let data;
  try { data = JSON.parse(raw); } catch (e) { return JSON.stringify({error: "invalid json"}); }
  if (typeof data.name !== "string" || data.name.length === 0) {
    return JSON.stringify({error: "name: required string"});
  }
  if (typeof data.count !== "number" || !isFinite(data.count)) {
    return JSON.stringify({error: "count: required number"});
  }
  return JSON.stringify({name: data.name, count: data.count, doubled: data.count * 2});
}
handleEcho(globalThis.__body || "{}");
