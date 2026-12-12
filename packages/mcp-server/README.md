# @kube-triage/mcp-server

A read-only [MCP](https://modelcontextprotocol.io) server over stdio for [kube-triage](https://github.com/Bilalkhanten/kube-triage). It exposes an `investigate` tool plus finer-grained read tools (each can be disabled in configuration) so an assistant can gather Kubernetes and Prometheus evidence during an incident.

Configuration and the tool permissions model are described in the [repository README](https://github.com/Bilalkhanten/kube-triage#mcp-server). MIT licensed.
