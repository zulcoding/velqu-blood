// Velqu contract (spike): one contract -> validation today;
// Treaty client / OpenAPI / QPack codegen are NOT ported yet.
export const contract = {
  health: { method: "GET", path: "/health", response: { status: "string", service: "string" } },
  echo: {
    method: "POST", path: "/echo",
    body: { name: "string", count: "number" }, // both required
    response: { name: "string", count: "number", doubled: "number" },
  },
};
