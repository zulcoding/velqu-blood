#!/usr/bin/env python3
"""Independently verify the OpenAPI and Blood host routes against contract.js."""
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent.parent


def require(ok, message):
    if not ok:
        raise ValueError(message)


def unique_object(pairs):
    obj = {}
    for key, value in pairs:
        require(key not in obj, f"duplicate JSON key: {key!r}")
        obj[key] = value
    return obj


def read_routes():
    text = (ROOT / "contract.js").read_text()
    exported = re.search(r"^export const contract\s*=\s*(\{.*\})\s*;\s*\Z", text, re.M | re.S)
    require(exported is not None, "contract.js: expected a JSON contract export")
    contract = json.loads(exported[1], object_pairs_hook=unique_object)
    routes = {}
    for name, route in contract.items():
        key = (route["method"], route["path"])
        require(key not in routes, f"contract.js: duplicate route {key}")
        require(key[0].isalpha() and key[0].isupper() and key[1].startswith("/"),
                f"contract.js: invalid method/path for {name}")
        routes[key] = (name, route)
    return routes


def check_schema(got, fields, label):
    require(set(got) == {"type", "properties", "required", "additionalProperties"}
            and got["type"] == "object" and got["additionalProperties"] is True,
            f"{label}: expected object schema permitting additional properties")
    required = got["required"]
    require(isinstance(required, list) and len(required) == len(fields)
            and set(required) == fields.keys(), f"{label}: wrong required fields")
    require(got["properties"].keys() == fields.keys(), f"{label}: wrong properties")
    for field, kind in fields.items():
        prop = got["properties"][field]
        require(kind in {"string", "number", "boolean"}, f"{label}.{field}: unknown contract type")
        if kind == "string":
            require(prop == {"type": "string", "minLength": 1} and type(prop["minLength"]) is int,
                    f"{label}.{field}: expected a nonempty string schema")
        else:
            require(prop == {"type": kind}, f"{label}.{field}: expected {kind} schema")


def check_openapi(routes):
    doc = json.loads((ROOT / "generated/openapi.json").read_text(), object_pairs_hook=unique_object)
    require(doc["openapi"] == "3.1.0", "expected OpenAPI 3.1.0")
    paths = doc["paths"]
    require(paths.keys() == {path for _, path in routes}, "OpenAPI: path set differs from contract")
    for path, operations in paths.items():
        methods = {method.lower() for method, p in routes if p == path}
        require(operations.keys() == methods, f"OpenAPI {path}: method set differs from contract")
    for (method, path), (name, route) in routes.items():
        label = f"OpenAPI {method} {path} ({name})"
        op = paths[path][method.lower()]
        require(op["operationId"] == name, f"{label}: wrong operationId")
        for status, fields in (("200", route["response"]), ("400", {"error": "string"})):
            check_schema(op["responses"][status]["content"]["application/json"]["schema"],
                         fields, f"{label} response {status}")
        if route.get("body"):
            body = op["requestBody"]
            require(body["required"] is True, f"{label}: requestBody must be required")
            check_schema(body["content"]["application/json"]["schema"], route["body"], f"{label} body")
        else:
            require("requestBody" not in op, f"{label}: unexpected requestBody")
        print(f"ok {label}")


# Parse the complete literal match table in the host, not the generated JS.
# An unfamiliar routing form is an error: update the checker when changing
# the table's structure, rather than silently ignoring unrecognized branches.
METHOD = re.compile(r"\s*\.([A-Z][A-Za-z0-9]*)\s*=>\s*\{")
ROUTE = re.compile(
    r'\s*if path\s*==\s*"(/[^"\n]*)"\s*\{\s*'
    r'run_handler\(mut h\.pool,\s*"([A-Za-z_][A-Za-z0-9_]*)",\s*'
    r'("\{\}"|span_str\(rx, req\.body\))\)\s*\}\s*else\s+'  # expect else-if or fallback
)
NOT_ALLOWED = r'Reply\s*\{\s*status:\s*405u16,\s*body:\s*"\{\\"error\\":\\"method not allowed\\"\}"\s*\}'
NOT_FOUND = r'Reply\s*\{\s*status:\s*404u16,\s*body:\s*"\{\\"error\\":\\"not found\\"\}"\s*\}'
METHOD_END = re.compile(r'if known\s*\{\s*' + NOT_ALLOWED
                        + r'\s*\}\s*else\s*\{\s*' + NOT_FOUND + r'\s*\}\s*\},?')
TABLE_END = re.compile(r'\s*_\s*=>\s*' + NOT_ALLOWED + r',\s*\}\s*')


def check_host(routes):
    source = (ROOT / "main.blood").read_text()
    host = source.split("// END GENERATED HANDLER\n", 1)[1]
    table = re.search(
        r'^\s*let known: bool = (?P<known>[^\n]+)\n'
        r'\s*let answer: Reply = match req\.head\.method \{(?P<arms>.*?)'
        r'^\s*let body_bytes:', host, re.M | re.S,
    )
    require(table is not None, "main.blood: expected the literal host route table")
    known = []
    for part in table["known"].split("||"):
        literal = re.fullmatch(r'\s*path\s*==\s*"(/[^"\n]*)"\s*', part)
        require(literal is not None, f"main.blood: unexpected known-path term {part!r}")
        known.append(literal[1])
    require(len(known) == len(set(known)) and set(known) == {path for _, path in routes},
            "main.blood: known-path set differs from contract or contains duplicates")

    arms = table["arms"]
    pos = 0
    actual = {}
    methods = set()
    while match := METHOD.match(arms, pos):
        method = match[1].upper()
        require(method not in methods, f"main.blood: duplicate method arm {method}")
        methods.add(method)
        pos = match.end()
        while branch := ROUTE.match(arms, pos):
            path, name, body = branch.groups()
            key = (method, path)
            require(key not in actual, f"main.blood: duplicate route {method} {path}")
            actual[key] = (name, body != '"{}"')
            pos = branch.end()
        end = METHOD_END.match(arms, pos)
        require(end is not None, f"main.blood: unrecognized routing branch under {method}")
        pos = end.end()
    require(TABLE_END.fullmatch(arms, pos) is not None, "main.blood: unrecognized route table or fallback")
    require(methods == {method for method, _ in routes}, "main.blood: method set differs from contract")
    require(re.findall(r'\brun_handler\s*\(', host[:table.start()] + host[table.end():]) == ["run_handler("],
            "main.blood: expected only the run_handler definition outside the table")
    expected = {key: (name, bool(route.get("body"))) for key, (name, route) in routes.items()}
    require(actual == expected, f"main.blood: route/dispatch mismatch: got {actual}, expected {expected}")
    print("ok Blood host method/path, dispatch names, and body routing")


def main():
    try:
        routes = read_routes()
        check_openapi(routes)
        check_host(routes)
    except (OSError, IndexError, KeyError, ValueError, TypeError, AttributeError) as exc:
        sys.exit(f"parity failed: {exc}")
    print("parity ok: OpenAPI and Blood host match contract")


if __name__ == "__main__":
    main()
