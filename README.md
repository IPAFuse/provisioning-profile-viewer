# Provisioning Profile Viewer

Read an Apple provisioning profile in your browser before you trust it. Drop a `.mobileprovision`, a macOS `.provisionprofile`, or an `.ipa` (the embedded `Payload/*.app/embedded.mobileprovision` is read) and the page shows the profile's team, App ID, expiry, device count and entitlements. The file never leaves your device: there is no upload, no account and no analytics.

**Website version:** https://ipafuse.com/en/tools/provisioning-profile-viewer (available once the page is released; until then, run this package locally as shown below)

## What it reads

| Field | Source |
|---|---|
| Profile name / UUID | `Name`, `UUID` |
| Team name / Team ID | `TeamName`, `TeamIdentifier` |
| App ID name / application-identifier | `AppIDName`, `Entitlements["application-identifier"]` |
| Platforms | `Platform` |
| Created / Expires / days remaining | `CreationDate`, `ExpirationDate` |
| TimeToLive | `TimeToLive` (days) |
| Device count | `ProvisionedDevices` — **count only, UDIDs are never displayed** |
| Enterprise flag | `ProvisionsAllDevices` (unlimited devices) |
| Entitlements | key/value list; notable keys (`get-task-allow`, `aps-environment`, HealthKit, App Groups, iCloud, TestFlight) are highlighted |
| Developer certificates | one summary per `DeveloperCertificates` entry: subject, validity, days remaining, status |

## What it deliberately does not do

- **No signature verification.** The CMS/PKCS#7 wrapper is only unwrapped, never verified — Apple's chain lives in system keychains and cannot be verified in a browser. This is a static viewer.
- **No online checks.** Nothing is fetched; the demo page blocks network access entirely with `connect-src 'none'`.
- **No UDID disclosure.** `ProvisionedDevices` is shown as a count only.

## Format notes

- The `.mobileprovision` CMS SignedData payload is extracted and parsed as an XML or binary plist.
- Unsigned plist profiles produced by some tools are accepted too.
- For an `.ipa` input only the central directory and the one `embedded.mobileprovision` entry are read, so memory use is independent of the archive size.

## Use

```html
<script type="module">
  import { inspectProvisioningProfile } from "./dist/provisioning-profile-viewer.js";
  const result = await inspectProvisioningProfile(fileInput.files[0]);
  if (result.ok) console.log(result.info);
  else console.log(result.reason); // machine-readable failure code
</script>
```

The parse uses WebCrypto only for local hashing; `pkijs`/`asn1js` are bundled into `dist/` (license comments preserved). `npm run build` (or `node build.mjs`) regenerates `dist/` from `src/`.

## Demo page

`index.html` is a self-contained demo. Serve the folder over local HTTP and open it, or open `index.html` via any static server — the page's CSP blocks all network access.

## About

Maintained by [IPAFuse](https://ipafuse.com), a paid iOS signing-certificate service. This tool is free and open source: it works fully without buying anything, runs entirely in your browser, and sends nothing anywhere. For vendor-neutral background on profiles, certificates and sideloading, see the [iOS sideloading guide](https://github.com/ds0515/ios-sideload-guide).

## License

MIT — see [LICENSE](LICENSE).
