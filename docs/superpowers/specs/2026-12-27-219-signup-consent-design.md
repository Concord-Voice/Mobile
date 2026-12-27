# Registration on current and older servers

The current server requires separate age, Terms of Service and Privacy Policy acknowledgments. Registration must capture the user’s choices for the selected service. Prefer the service’s public HTTPS links and identify Concord Voice defaults when the service omits them, as Desktop does. Keep links separate from the checkbox actions. Discard stale metadata and choices after a server change. Keep the existing native identity lifecycle and leave login unchanged.

## Acceptance criteria

- Require 12–128 UTF-8 bytes and three of the four server-defined ASCII character categories. Never transform the password.
- Use accessible, initially unchecked controls. Declining any required choice prevents registration. Send only the actual values.
- Verify exact JSON, server changes, refused requests, current and v0.6.0 servers, and existing login. Check both native platforms and document the user flow.
