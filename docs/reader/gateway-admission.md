# Gateway admission: the hosted reader per stack

Read NablaZ's open record: agent actions under permission, cited. Evidence, not a verdict.

The record covers the whole AI agent economy, on and off chain, in any industry. It is read through two doors, HTTP
and MCP. This page
gives the admission entry for each gateway or sandbox that sits between an agent and the reader, so the operator can
paste it in. It sits beside the directory listings (`docs/runbooks/hosted-read.md`, "Secondary directories").

Each entry admits the reader as it is: keyless. NablaZ issues no credential for any stack and none is needed. Where a
stack asks for a credential of its own, that credential belongs to the operator's gateway, never to NablaZ.

## The doors every entry admits

Read from `https://read.nablaz.io` on 2026-11-30 (18:22–18:31 UTC), with no credential and no extra header:

| Request | Response |
|---|---|
| `POST /mcp` `initialize`, `protocolVersion` `2025-06-18` | 200 `application/json`, the same version back, `serverInfo` `io.nablaz/reader` 0.1.3 (name and version are `server.json`'s; `nablaz-read` 0.1.0 on the date above), capability `tools` |
| `POST /mcp` `initialize`, `protocolVersion` `2025-11-25` | 200, the same version back |
| `POST /mcp` `notifications/initialized` | 202, empty body |
| `POST /mcp` `tools/list` | 200, one tool: `read_subject` (`chainId`, `address`), `readOnlyHint: true` |
| `POST /mcp` `tools/call` `read_subject` | 200, the line `chain <id>, as of block <n>`, then the `GET /read` JSON |
| `POST /mcp` with `Authorization: Bearer placeholder` | 200: the header is accepted and ignored |
| `GET /mcp`, `DELETE /mcp` | 405 `method not allowed` |
| `OPTIONS /mcp` | 405 (no CORS headers) |
| `GET /read/:chainId/:address` | 200 `application/json`, the HTTP door |
| `GET /`, `HEAD /` | 302 to `https://nablaz.io/read` (404 on the date above) |
| `POST /`, `GET /nope` | 404 |

So the MCP door is one path, `/mcp`, answered on `POST` only, and the one tool is `read_subject`. An allowlist that
names that path and that tool admits all of it.

The ignored bearer is this server's behaviour, read on the date above. It is not a statement about any gateway.

## Bifrost

Source: https://docs.getbifrost.ai/mcp/connecting-to-servers.md and https://docs.getbifrost.ai/mcp/auth/none.md,
read 2026-11-30. `auth_type: "none"` is documented ("the default", for servers that need no upstream
authentication). `tools_to_execute` is the tool allowlist: only the tools it names are admitted. The client `name`
takes no spaces or hyphens.

```json
{
  "mcp": {
    "client_configs": [
      {
        "name": "nablaz_read",
        "connection_type": "http",
        "connection_string": "https://read.nablaz.io/mcp",
        "auth_type": "none",
        "tools_to_execute": ["read_subject"]
      }
    ]
  }
}
```

The same entry through Bifrost's API is a `POST /api/mcp/client` with these five fields. `connection_type` and
`auth_type` cannot be changed after creation; to change them, delete the client and add it again.

## Kong AI Gateway

Source: https://developer.konghq.com/plugins/ai-mcp-proxy/ and
https://developer.konghq.com/plugins/ai-mcp-proxy/examples/passthrough-listener/, read 2026-11-30. The
`ai-mcp-proxy` plugin is AI Gateway Enterprise only, Kong Gateway 3.12 or later. `passthrough-listener` mode
forwards MCP requests to the Service's upstream without converting tools.

```yaml
_format_version: "3.0"
services:
  - name: nablaz-read
    url: https://read.nablaz.io
    routes:
      - name: nablaz-read-mcp
        paths:
          - /mcp
        strip_path: false
    plugins:
      - name: ai-mcp-proxy
        config:
          mode: passthrough-listener
          max_request_body_size: 1048576
```

`strip_path: false` keeps `/mcp` on the forwarded path. A forward that drops it reaches `/`, where the reader answers
a `POST` with 404.
This entry names no ACL. Kong's ACL rules say a request with no ACL configured is allowed, and its ACLs are keyed to
an authenticated Consumer, from a Kong AuthN plugin. Kong's docs do not say how an ACL treats a request with no
Consumer, so a tool-level ACL is left to an operator who already authenticates its own agents. The upstream has one
tool, read-only, so the route already admits exactly `read_subject`.

## LiteLLM

Source: https://docs.litellm.ai/docs/mcp_config_reference and https://docs.litellm.ai/docs/mcp_control, read
2026-11-30. `auth_type` is optional; `none`, or leaving it out, sends no upstream auth header. Set `transport`:
the YAML loader defaults to `http` (Streamable HTTP), the management API to `sse`. `allowed_tools` blocks every tool
it does not name; names are case-sensitive.

```yaml
mcp_servers:
  nablaz_read:
    url: "https://read.nablaz.io/mcp"
    transport: "http"
    auth_type: "none"
    allowed_tools: ["read_subject"]
```

LiteLLM prefixes each tool with its server name when it lists tools to clients (its docs' example:
`github_mcp-search_issues`). Its docs show `allowed_tools` with bare upstream names, as above, and do not say whether
the prefixed form is accepted there. LiteLLM's own `/mcp` endpoint takes a LiteLLM key from the agent; the leg from
LiteLLM to the reader carries none.

## NemoClaw and OpenShell

Sources, read 2026-11-30:

- https://docs.nvidia.com/nemoclaw/latest/user-guide/openclaw/manage-sandboxes/mcp-servers/add-an-mcp-server.md
- https://docs.nvidia.com/nemoclaw/latest/user-guide/openclaw/manage-sandboxes/mcp-servers/manage-mcp-servers.md
- https://docs.nvidia.com/nemoclaw/latest/user-guide/openclaw/reference/troubleshoot-mcp-servers.md
- https://docs.nvidia.com/nemoclaw/latest/user-guide/openclaw/network-policy/configure-policies/create-custom-policy-presets.md
- https://raw.githubusercontent.com/ai-openshell/openshell/v0.0.116/docs/reference/policy-schema.mdx

**The managed path does not fit a keyless server.** `nemoclaw <sandbox> mcp add` is documented for authenticated
Streamable HTTP servers: "NemoClaw requires exactly one `--env` bearer credential per server". The docs do not say whether a keyless server, an empty variable or an arbitrary value is accepted. Their
post-add probe expects a placeholder request to succeed and a control request to be rejected. Of an endpoint that
accepts both, the docs say it reports `ok: null`. This reader accepts both, because it ignores the header. A bearer
made up to satisfy `mcp add` would therefore be a credential that authenticates nothing.

**The keyless path is a custom policy preset.** NemoClaw documents it for "an agent-native URL registration that is
outside the managed workflow". It uses `protocol: rest` for this HTTP route, "even though Streamable HTTP MCP carries
JSON-RPC". The entry below is NemoClaw's recipe with the reader's host. It adds one rule for the HTTP door.

```yaml
preset:
  name: nablaz-read
  description: "NablaZ open reader, keyless: MCP at /mcp, HTTP at /read"
network_policies:
  nablaz_read:
    name: nablaz_read
    endpoints:
      - host: read.nablaz.io
        port: 443
        protocol: rest
        enforcement: enforce
        rules:
          - allow: { method: GET, path: "/mcp" }
          - allow: { method: POST, path: "/mcp" }
          - allow: { method: DELETE, path: "/mcp" }
          - allow: { method: GET, path: "/read/**" }
    binaries:
      - { path: /usr/local/bin/node }
```

Apply it from a file. NemoClaw shows the egress it would open and asks before applying:

```sh
nemoclaw <sandbox> policy add --from-file ./nablaz-read.yaml --dry-run
nemoclaw <sandbox> policy add --from-file ./nablaz-read.yaml
```

- `GET` and `DELETE` on `/mcp` stay as in NemoClaw's recipe. The reader answers both with 405, which a Streamable
  HTTP client reads as "no stream, no session". Dropping the two rules would replace that answer with the sandbox's
  denial.
- `binaries` names the process that opens the connection. Node is the recipe's assumption. Confirm it with
  `nemoclaw <sandbox> exec -- which node`. Add `/usr/bin/curl` (or whatever the agent runs) for the HTTP door. NemoClaw:
  "A preset with an endpoint but no matching binary authorizes no process."
- Schema check: NemoClaw pins its MCP compatibility list to OpenShell `v0.0.116`. At that tag, the OpenShell policy
  schema defines `host`, `port`, `protocol` (`rest` among its values), `enforcement` (`enforce` or `audit`),
  `rules` with `allow` `{ method, path }` (path a glob), and `binaries` `{ path }`. `protocol: rest` needs `rules` or
  `access`; this entry has `rules`. The `preset:` wrapper is NemoClaw's, not OpenShell's.
- The MCP client inside the sandbox is then pointed at `https://read.nablaz.io/mcp` with no auth, through the
  agent's own configuration. NemoClaw's docs note that this path bypasses its credential replacement and generated
  egress policy. That is what the preset replaces.
