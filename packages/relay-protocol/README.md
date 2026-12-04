# @ganglion/xacpx-relay-protocol

Shared protocol for the xacpx Cordis kernel and relay transports:

- the 44 core RPC definitions, schemas, registry, client, and realtime events;
- the versioned JSON envelope used by relay WebSockets;
- remote-session, recoverable-terminal, and desktop tunnel payloads and validators;
- shared bounds and workspace-name helpers.

Pure types + codecs. No runtime dependencies; does not depend on xacpx.
