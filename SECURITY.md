# Security policy

## Data handling

This tool parses files entirely in the browser. There is no upload, no network request from the demo page (enforced by its Content-Security-Policy `connect-src 'none'`), and no analytics. Parsing results are shown on the page only.

`ProvisionedDevices` (device UDIDs) inside a profile is displayed as a **count only**; UDIDs are never rendered or logged.

## Supported versions

Only the latest published version of this package is supported.

## Reporting a vulnerability

Please report it privately and do not open a public issue for an unfixed vulnerability. Use the IPAFuse support form at https://ipafuse.com/en/support or the support email address published on https://ipafuse.com, with “security: provisioning-profile-viewer” in the subject line. Never send real certificates, passwords or device identifiers.
