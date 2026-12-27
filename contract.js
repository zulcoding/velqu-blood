// Velqu contract (spike): ONE source of truth.
// tools/codegen.py reads the JSON object below and generates:
//   generated/validation.js  (request + response validators)
//   generated/treaty.js      (Treaty client, JSON + QPack modes)
//   generated/openapi.json   (OpenAPI 3.1, JSON + QPack media types)
//   generated/qpack.js       (QPack binary codec, field-id = field order)
//   generated/handler.js     (runtime handler, injected into main.blood)
//   routing table            (injected into main.blood GENERATED ROUTING)
// Keep the object JSON-compatible (quoted keys) so codegen needs no JS eval.
export const contract = {
  "health": {
    "method": "GET", "path": "/health",
    "response": { "status": "string", "service": "string" }
  },
  "echo": {
    "method": "POST", "path": "/echo",
    "body": { "name": "string", "count": "number" },
    "response": { "name": "string", "count": "number", "doubled": "number" }
  },
  "sum": {
    "method": "POST", "path": "/sum",
    "body": { "a": "number", "b": "number" },
    "response": { "sum": "number" }
  }
};
