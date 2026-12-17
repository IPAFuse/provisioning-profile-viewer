// Synced from the IPAFuse website source. Edit upstream, then re-run the export.
/**
 * 描述文件（.mobileprovision / .provisionprofile）本地解析（client-only，零网络请求）。
 *
 * - 直接拖入的文件：CMS SignedData 载荷里的 plist（也容忍个别工具产出的未签名纯 plist）；
 * - 拖入 .ipa：复用 ipa-inspector 的按需 ZIP 读取（zip-range/inflate），只解压
 *   Payload/*.app/embedded.mobileprovision 一个条目，内存占用与包大小无关；
 * - DeveloperCertificates 逐张交给 x509.ts 做摘要；个别坏证书计数后跳过，不影响其余展示。
 *
 * 只读静态内容，不验证签名链，也不联网。
 */
import { PlistParseError, parsePlist } from "./plist";
import { IPA_MAX_FILE_BYTES } from "./limits";
import { inflateEntry } from "./inflate";
import {
  ZipReadError,
  readCentralDirectory,
  readEntryData,
  sourceOf,
  type ByteSource,
  type ZipEntryInfo
} from "./zip-range";
import { extractCmsDataPayload } from "./cms";
import { daysUntil, summarizeCertificate, type CertSummary, type CertValidityStatus } from "./x509";

export type ProfileInspectFailure =
  | "EMPTY"
  | "TOO_LARGE"
  | "NOT_A_ZIP"
  | "IPA_CORRUPT"
  | "NO_PROFILE_IN_IPA"
  | "NOT_A_PROFILE"
  | "PLIST_CORRUPT"
  | "FILE_UNREADABLE";

export type NotableEntitlement =
  | "app_id"
  | "team"
  | "debug"
  | "testflight"
  | "push"
  | "healthkit"
  | "app_groups"
  | "icloud";

export type ProfileEntitlementEntry = {
  key: string;
  value: string;
  notable: NotableEntitlement | null;
};

export type ProfileInfo = {
  name: string | null;
  uuid: string | null;
  teamName: string | null;
  teamIdentifiers: string[];
  appIdName: string | null;
  /** Entitlements.application-identifier，如 "TEAMID.com.example.app"。 */
  applicationIdentifier: string | null;
  platforms: string[];
  creationDate: Date | null;
  expirationDate: Date | null;
  /** 距过期的天数；没有过期时间时为 null。 */
  daysRemaining: number | null;
  status: CertValidityStatus;
  /** plist 里的 TimeToLive（天数）。 */
  timeToLiveDays: number | null;
  /** ProvisionedDevices 数量；描述文件没有设备列表时为 null。只展示数量，不展开 UDID。 */
  provisionedDevicesCount: number | null;
  /** ProvisionsAllDevices=true（企业/In-House 描述文件）。 */
  provisionsAllDevices: boolean;
  entitlements: ProfileEntitlementEntry[];
  developerCertificates: CertSummary[];
  unreadableCertificates: number;
  /** 描述文件是从 .ipa 里读出来的（Payload/*.app/embedded.mobileprovision）。 */
  fromIpa: boolean;
};

export type ProfileInspection =
  | { ok: true; info: ProfileInfo }
  | { ok: false; reason: ProfileInspectFailure; detail?: string };

/** 描述文件本体很小（几 KB 到几十 KB），这里给的是兜底上限而不是内存边界。 */
export const PROFILE_MAX_FILE_BYTES = 16 * 1024 * 1024;
/** IPA 里 embedded.mobileprovision 解压后的上限。 */
const MAX_EMBEDDED_PROFILE_BYTES = 4 * 1024 * 1024;

export async function inspectProvisioningProfile(input: Blob | ArrayBuffer | Uint8Array): Promise<ProfileInspection> {
  let source: ByteSource;
  try {
    source = sourceOf(input);
  } catch {
    return { ok: false, reason: "FILE_UNREADABLE" };
  }
  if (source.size === 0) return { ok: false, reason: "EMPTY" };

  // PK 开头的输入按 .ipa 处理：复用 ipa-inspector 的按需读取，只取 embedded.mobileprovision。
  if (await looksLikeZip(source)) {
    if (source.size > IPA_MAX_FILE_BYTES) return { ok: false, reason: "TOO_LARGE", detail: `${source.size} bytes` };
    return inspectProfileInIpa(source);
  }

  if (source.size > PROFILE_MAX_FILE_BYTES) return { ok: false, reason: "TOO_LARGE", detail: `${source.size} bytes` };
  let bytes: Uint8Array;
  try {
    bytes = await source.read(0, source.size);
  } catch {
    return { ok: false, reason: "FILE_UNREADABLE" };
  }
  return parseProfileBytes(bytes, false);
}

async function looksLikeZip(source: ByteSource): Promise<boolean> {
  if (source.size < 2) return false;
  try {
    const head = await source.read(0, 2);
    return head[0] === 0x50 && head[1] === 0x4b;
  } catch {
    return false;
  }
}

async function inspectProfileInIpa(source: ByteSource): Promise<ProfileInspection> {
  let directory: Awaited<ReturnType<typeof readCentralDirectory>>;
  try {
    directory = await readCentralDirectory(source);
  } catch (error) {
    return zipFailure(error);
  }
  // 同名条目以后出现的为准，与 ipa.ts 的做法一致。
  const entries = new Map(directory.entries.map(entry => [entry.name, entry] as const));
  const appDir = [...entries.keys()].map(name => /^Payload\/[^/]+\.app\//.exec(name)?.[0]).find(Boolean);
  const profileEntry = appDir ? entries.get(`${appDir}embedded.mobileprovision`) : undefined;
  const usable = (entry: ZipEntryInfo | undefined): entry is ZipEntryInfo =>
    Boolean(entry && !entry.name.endsWith("/"));
  if (!appDir || !usable(profileEntry)) return { ok: false, reason: "NO_PROFILE_IN_IPA" };
  if (profileEntry.uncompressedSize > MAX_EMBEDDED_PROFILE_BYTES) {
    return { ok: false, reason: "TOO_LARGE", detail: `${profileEntry.uncompressedSize} bytes` };
  }
  let bytes: Uint8Array;
  try {
    bytes = await inflateEntry(profileEntry, await readEntryData(directory, profileEntry), MAX_EMBEDDED_PROFILE_BYTES);
  } catch (error) {
    return zipFailure(error);
  }
  if (bytes.byteLength === 0) return { ok: false, reason: "NO_PROFILE_IN_IPA" };
  return parseProfileBytes(bytes, true);
}

function zipFailure(error: unknown): ProfileInspection {
  if (!(error instanceof ZipReadError)) return { ok: false, reason: "IPA_CORRUPT" };
  switch (error.kind) {
    case "encrypted":
    case "corrupt":
    case "unsupported_method":
    case "plist_too_large":
      return { ok: false, reason: "IPA_CORRUPT" };
    default:
      return { ok: false, reason: "FILE_UNREADABLE" };
  }
}

/**
 * 描述文件字节 → plist。真实文件都是 CMS SignedData；个别工具产出未签名的纯 plist，
 * 这两种都接受，其他内容按 NOT_A_PROFILE 拒绝。
 */
async function parseProfileBytes(bytes: Uint8Array, fromIpa: boolean): Promise<ProfileInspection> {
  let plistBytes = bytes;
  let sawCms = false;
  if (!looksLikePlist(bytes)) {
    const cms = await extractCmsDataPayload(bytes);
    if (!cms.ok) {
      return { ok: false, reason: cms.reason === "no_payload" ? "NOT_A_PROFILE" : "NOT_A_PROFILE", detail: cms.reason };
    }
    sawCms = true;
    plistBytes = cms.payload;
  }
  void sawCms;
  let root: unknown;
  try {
    root = parsePlist(plistBytes);
  } catch (error) {
    // 根本不是 plist 的载荷多半不是描述文件；解析中途坏掉的才算 PLIST_CORRUPT。
    if (error instanceof PlistParseError && (error.code === "NOT_PLIST" || error.code === "EMPTY")) {
      return { ok: false, reason: "NOT_A_PROFILE", detail: error.code };
    }
    const detail = error instanceof PlistParseError ? `${error.code}: ${error.message}` : String(error).slice(0, 160);
    return { ok: false, reason: "PLIST_CORRUPT", detail };
  }
  if (root === null || typeof root !== "object" || Array.isArray(root)) {
    return { ok: false, reason: "NOT_A_PROFILE", detail: "root is not a dictionary" };
  }
  const fields = root as Record<string, unknown>;

  const entitlements = toEntitlementEntries(fields["Entitlements"]);
  const creationDate = toDate(fields["CreationDate"]);
  const expirationDate = toDate(fields["ExpirationDate"]);
  const now = Date.now();
  const status: CertValidityStatus = expirationDate && now > expirationDate.getTime()
    ? "expired"
    : creationDate && now < creationDate.getTime() ? "not_yet_valid" : "valid";

  const rawCertificates = Array.isArray(fields["DeveloperCertificates"]) ? fields["DeveloperCertificates"] : [];
  const developerCertificates: CertSummary[] = [];
  let unreadableCertificates = 0;
  for (const entry of rawCertificates) {
    const der = entry instanceof Uint8Array ? entry : null;
    const summary = der && der.byteLength > 0 ? await summarizeCertificate(der) : null;
    if (summary) developerCertificates.push(summary);
    else unreadableCertificates += 1;
  }

  return {
    ok: true,
    info: {
      name: pickString(fields, "Name"),
      uuid: pickString(fields, "UUID"),
      teamName: pickString(fields, "TeamName"),
      teamIdentifiers: pickStringArray(fields, "TeamIdentifier"),
      appIdName: pickString(fields, "AppIDName"),
      applicationIdentifier: entitlements.find(entry => entry.key === "application-identifier")?.value ?? null,
      platforms: pickStringArray(fields, "Platform"),
      creationDate,
      expirationDate,
      daysRemaining: expirationDate ? daysUntil(expirationDate, now) : null,
      status,
      timeToLiveDays: typeof fields["TimeToLive"] === "number" && Number.isFinite(fields["TimeToLive"]) ? fields["TimeToLive"] : null,
      provisionedDevicesCount: Array.isArray(fields["ProvisionedDevices"]) ? fields["ProvisionedDevices"].length : null,
      provisionsAllDevices: fields["ProvisionsAllDevices"] === true,
      entitlements,
      developerCertificates,
      unreadableCertificates,
      fromIpa
    }
  };
}

const NOTABLE_ENTITLEMENT_RULES: Array<[RegExp, NotableEntitlement]> = [
  [/^application-identifier$/, "app_id"],
  [/^com\.apple\.developer\.team-identifier$/, "team"],
  [/^get-task-allow$/, "debug"],
  [/^beta-reports-active$/, "testflight"],
  [/^aps-environment$/, "push"],
  [/^com\.apple\.developer\.healthkit/, "healthkit"],
  [/^com\.apple\.security\.application-groups/, "app_groups"],
  [/^(com\.apple\.developer\.icloud|com\.apple\.developer\.ubiquity)/, "icloud"]
];

function toEntitlementEntries(value: unknown): ProfileEntitlementEntry[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const record = value as Record<string, unknown>;
  return Object.keys(record).map(key => ({
    key,
    value: stringifyPlistValue(record[key]),
    notable: NOTABLE_ENTITLEMENT_RULES.find(([pattern]) => pattern.test(key))?.[1] ?? null
  }));
}

function stringifyPlistValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(item => stringifyPlistValue(item)).join(", ");
  return "";
}

function looksLikePlist(bytes: Uint8Array): boolean {
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  while (start < bytes.byteLength) {
    const byte = bytes[start];
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      start += 1;
      continue;
    }
    break;
  }
  if (start >= bytes.byteLength) return false;
  return bytes[start] === 0x3c || hasAsciiPrefix(bytes, start, "bplist");
}

function hasAsciiPrefix(bytes: Uint8Array, from: number, text: string): boolean {
  if (from + text.length > bytes.byteLength) return false;
  return Array.from(text).every((ch, i) => bytes[from + i] === ch.charCodeAt(0));
}

function pickString(fields: Record<string, unknown>, key: string): string | null {
  const value = fields[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function pickStringArray(fields: Record<string, unknown>, key: string): string[] {
  const value = fields[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function toDate(value: unknown): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}
