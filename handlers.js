// Handler implementations (business logic only).
// Validation, dispatch, Treaty client and OpenAPI are GENERATED from
// contract.js by tools/codegen.py — do not hand-write validation here.
// Each impl receives the validated body object ({} for bodyless routes)
// and returns the response object; generated code validates the response
// against the contract before it leaves the sandbox.
var impls = {
  health: function (data) {
    return {status: "ok", service: "velqu-blood"};
  },
  echo: function (data) {
    return {name: data.name, count: data.count, doubled: data.count * 2};
  },
  sum: function (data) {
    return {sum: data.a + data.b};
  }
};
