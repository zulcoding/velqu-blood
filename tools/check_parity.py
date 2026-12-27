#!/usr/bin/env python3
"""Assert generated/openapi.json matches contract.js exactly:
every route path/method present, body+response schema fields/types/required
equal, and no extra paths. Exits nonzero on mismatch."""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from codegen import load_contract, schema  # noqa: E402

contract = load_contract()
doc = json.loads((ROOT / "generated/openapi.json").read_text())
assert doc["openapi"] == "3.1.0", doc.get("openapi")
want_paths = {r["path"] for r in contract.values()}
assert set(doc["paths"]) == want_paths, (set(doc["paths"]), want_paths)
for name, route in contract.items():
    op = doc["paths"][route["path"]][route["method"].lower()]
    assert op["operationId"] == name, op
    got_resp = op["responses"]["200"]["content"]["application/json"]["schema"]
    assert got_resp == schema(route["response"]), (name, got_resp)
    got_qp = op["responses"]["200"]["content"]["application/x-qpack"]["schema"]
    assert got_qp == schema(route["response"]), (name, got_qp)
    if route.get("body"):
        got_body = op["requestBody"]["content"]["application/json"]["schema"]
        assert got_body == schema(route["body"]), (name, got_body)
        got_qbody = op["requestBody"]["content"]["application/x-qpack"]["schema"]
        assert got_qbody == schema(route["body"]), (name, got_qbody)
    else:
        assert "requestBody" not in op, name
    print(f"ok openapi {route['method']} {route['path']} ({name})")
print("parity ok: openapi == contract")
