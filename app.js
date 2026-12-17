import { inspectProvisioningProfile } from "./dist/provisioning-profile-viewer.js";

const out = document.getElementById("out");
const input = document.getElementById("file");
const drop = document.getElementById("drop");
let current = 0;

const FAILURES = {
  EMPTY: "This file is empty.",
  TOO_LARGE: "This file is larger than the 16 MiB (1.5 GiB for an IPA) limit.",
  NOT_A_ZIP: "This looks like an archive but is not a readable ZIP, so it cannot be an IPA.",
  IPA_CORRUPT: "This archive is corrupted, password-protected or unreadable.",
  NO_PROFILE_IN_IPA: "No Payload/*.app/embedded.mobileprovision was found inside this archive.",
  NOT_A_PROFILE: "This file is neither a provisioning profile nor a readable plist.",
  PLIST_CORRUPT: "The plist inside this profile could not be parsed.",
  FILE_UNREADABLE: "The browser could not read the file.",
};

const NOTABLE = {
  app_id: "App ID",
  team: "Team ID",
  debug: "Debuggable (get-task-allow)",
  testflight: "TestFlight",
  push: "Push (aps-environment)",
  healthkit: "HealthKit",
  app_groups: "App Groups",
  icloud: "iCloud",
};

const STATUS_CLASS = { valid: "ok", expired: "expired", not_yet_valid: "warn" };

function row(label, value) {
  const tr = document.createElement("tr");
  const th = document.createElement("th");
  const td = document.createElement("td");
  th.textContent = label;
  td.textContent = value ?? "Not set";
  tr.append(th, td);
  return tr;
}

function dateOrNull(date) {
  return date ? new Intl.DateTimeFormat().format(date) : null;
}

function render(info) {
  out.replaceChildren();
  const table = document.createElement("table");
  table.append(
    row("Profile name", info.name),
    row("UUID", info.uuid),
    row("Team name", info.teamName),
    row("Team ID", info.teamIdentifiers.join(", ")),
    row("App ID name", info.appIdName),
    row("application-identifier", info.applicationIdentifier),
    row("Platforms", info.platforms.join(", ")),
    row("Created", dateOrNull(info.creationDate)),
    row("Expires", dateOrNull(info.expirationDate)),
    row("Days remaining", info.daysRemaining),
    row("TimeToLive (days)", info.timeToLiveDays),
    row("Devices", info.provisionsAllDevices ? "Enterprise profile: unlimited devices (ProvisionsAllDevices)" : info.provisionedDevicesCount),
  );
  const status = document.createElement("tr");
  status.append(
    Object.assign(document.createElement("th"), { textContent: "Status" }),
    Object.assign(document.createElement("td"), { textContent: info.status, className: STATUS_CLASS[info.status] ?? "" }),
  );
  table.append(status);
  out.append(table);

  const entTitle = document.createElement("h2");
  entTitle.textContent = "Entitlements";
  const entList = document.createElement("ul");
  for (const entry of info.entitlements) {
    const li = document.createElement("li");
    const code = document.createElement("code");
    code.textContent = entry.key;
    li.append(code, ` ${entry.value}`);
    if (entry.notable) {
      const badge = document.createElement("span");
      badge.className = "muted";
      badge.textContent = ` [${NOTABLE[entry.notable] ?? entry.notable}]`;
      li.append(badge);
    }
    entList.append(li);
  }
  out.append(entTitle, entList);

  const certTitle = document.createElement("h2");
  certTitle.textContent = `Developer certificates (${info.developerCertificates.length})`;
  out.append(certTitle);
  const certTable = document.createElement("table");
  for (const cert of info.developerCertificates) {
    certTable.append(
      row("Subject", cert.subjectDn),
      row("Valid from", new Intl.DateTimeFormat().format(cert.notBefore)),
      row("Valid until", new Intl.DateTimeFormat().format(cert.notAfter)),
      row("Days remaining", cert.daysRemaining),
      row("Status", cert.status),
    );
  }
  out.append(certTable);
  if (info.unreadableCertificates > 0) {
    const warn = document.createElement("p");
    warn.className = "warn";
    warn.textContent = `${info.unreadableCertificates} certificate entr(ies) could not be read; counted but not shown.`;
    out.append(warn);
  }
  if (info.fromIpa) {
    const src = document.createElement("p");
    src.className = "muted";
    src.textContent = "Read from Payload/*.app/embedded.mobileprovision inside the IPA.";
    out.append(src);
  }
}

function fail(reason) {
  out.replaceChildren();
  const p = document.createElement("p");
  p.className = "error";
  p.textContent = FAILURES[reason] ?? "This file could not be read as a provisioning profile.";
  out.append(p);
}

async function handle(file) {
  if (!file) return;
  const pick = ++current;
  out.replaceChildren(Object.assign(document.createElement("p"), { textContent: "Reading locally…", className: "muted" }));
  const result = await inspectProvisioningProfile(file);
  if (pick !== current) return;
  if (result.ok) render(result.info);
  else fail(result.reason);
}

input.addEventListener("change", () => { void handle(input.files?.[0]); input.value = ""; });
for (const [kind, handler] of [["dragover", true], ["dragleave", false], ["drop", false]]) {
  drop.addEventListener(kind, (event) => {
    event.preventDefault();
    drop.classList.toggle("over", handler);
    if (kind === "drop") void handle(event.dataTransfer.files?.[0]);
  });
}
