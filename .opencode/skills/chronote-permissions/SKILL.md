---
name: chronote-permissions
description: Explain or audit Chronote authentication and authorization. Use for who can see a meeting, retrieve a transcript, share links, change access or server settings, and for suspected unexpected access across Discord, the portal, Ask, desktop and MCP.
---

# Trace a Chronote permission decision

Start with the [meeting access reference](../../../docs/meeting-access.md). It maps the current rules to the code and tests. Separate what the product permits, what a server configured, and what the evidence shows happened.

1. Identify the action and entry point. A dashboard result, Discord button, server share, public share, live stream, Ask answer and file download can follow different rules. Record the identity type and the server that owns the resource. A signed-in account, role name or visible button alone proves little.
2. For a production question, match the running revision to source. Check the effective settings and meeting state at the relevant time if authorized. Report an unknown instead of substituting local defaults or today's roles for historical facts.
3. Follow the route guard through the decision and response. For a personal recording, check the owner's grants. For a server meeting, confirm current membership and distinguish portal browsing, a direct meeting link and a restricted client. Check owner or Administrator, explicit selections, then applicable defaults. A selected-only list stops inheritance. Separate reading, managing, sharing, publishing and retrieving each artifact. Explain every qualifying route and which one, if any, the evidence establishes.
4. For an incident, use the private operations instructions and incident record. Start with authorized tenant-scoped counts and metadata. Keep identifiers, reports, correspondence and operational evidence out of this repository. Do not request meeting content, credentials, signed URLs or share tokens. Use synthetic fixtures for tests.
5. State what is known, what remains unknown, what can reduce exposure now and what that action cannot recall. Preserve read-only scope unless a separate action is authorized.

When changing a rule, update the shared reference and the affected route tests together. Verify the decision on both the allowed and denied paths. Verify old records and links, current role IDs, revoked membership, lost channels, saved answers, active streams, audio ranges and restricted clients. Verify published Discord copies separately.

For a local decision check, run `yarn test --runInBand meetingPrivacy.test serverAccess.test meetingAccess.test meetingSharesRouter.test`. For browser behavior use `yarn test:e2e test/e2e/meetingPrivacy.spec.ts`. A passing local test says nothing about which revision serves a particular user.
