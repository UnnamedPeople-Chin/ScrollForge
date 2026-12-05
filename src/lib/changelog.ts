import rawReleases from "../data/changelog.json";

export type ChangeKind = "new" | "improved" | "fixed";

export interface ChangelogItem {
  kind: ChangeKind;
  text: string;
}

export interface ChangelogRelease {
  version: string;
  date: string;
  title: string;
  summary: string;
  changes: ChangelogItem[];
}

export interface ParsedUpdateNoteLine {
  kind: ChangeKind | "note";
  text: string;
}

export const LAST_SEEN_VERSION_KEY = "scrollforge_last_seen_version";
export const JUST_UPDATED_FROM_KEY = "scrollforge_just_updated_from";

export const CHANGELOG_RELEASES: readonly ChangelogRelease[] =
  rawReleases as ChangelogRelease[];

export function normalizeVersion(v: string): string {
  return v.trim().replace(/^[vV]/, "");
}

function parseVersionParts(v: string): number[] {
  const cleaned = normalizeVersion(v).split(/[-+]/)[0] ?? "";
  if (!cleaned) return [0, 0, 0];
  return cleaned.split(".").map((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
}

export function compareSemver(a: string, b: string): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function getReleaseEntry(version: string): ChangelogRelease | undefined {
  const norm = normalizeVersion(version);
  return CHANGELOG_RELEASES.find((r) => normalizeVersion(r.version) === norm);
}

export function getChangesSince(
  currentVersion: string,
  previousVersion: string | null,
): ChangelogRelease[] {
  const currentNorm = normalizeVersion(currentVersion);
  if (previousVersion) {
    const prevNorm = normalizeVersion(previousVersion);
    if (compareSemver(currentNorm, prevNorm) > 0) {
      const ranged = CHANGELOG_RELEASES.filter(
        (r) =>
          compareSemver(r.version, currentNorm) <= 0 &&
          compareSemver(r.version, prevNorm) > 0,
      );
      if (ranged.length > 0) return ranged;
    }
  }
  const exact = getReleaseEntry(currentNorm);
  if (exact) return [exact];
  return CHANGELOG_RELEASES.length > 0 ? [CHANGELOG_RELEASES[0]] : [];
}

export function readPriorInstallMarker(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return Boolean(
      localStorage.getItem("scrollforge_theme") ||
        localStorage.getItem(LAST_SEEN_VERSION_KEY) ||
        localStorage.getItem(JUST_UPDATED_FROM_KEY),
    );
  } catch {
    return false;
  }
}

export function detectPostUpdate(params: {
  currentVersion: string;
  hadPriorInstall: boolean;
}): {
  shouldShow: boolean;
  fromVersion: string | null;
  shouldRecordSilently: boolean;
} {
  const current = normalizeVersion(params.currentVersion);
  let lastSeen: string | null = null;
  let justUpdatedFrom: string | null = null;
  try {
    if (typeof localStorage !== "undefined") {
      lastSeen = localStorage.getItem(LAST_SEEN_VERSION_KEY);
      justUpdatedFrom = localStorage.getItem(JUST_UPDATED_FROM_KEY);
    }
  } catch {
    return { shouldShow: false, fromVersion: null, shouldRecordSilently: false };
  }

  if (justUpdatedFrom && compareSemver(current, justUpdatedFrom) > 0) {
    return {
      shouldShow: true,
      fromVersion: normalizeVersion(justUpdatedFrom),
      shouldRecordSilently: false,
    };
  }

  if (lastSeen) {
    if (compareSemver(current, lastSeen) > 0) {
      return {
        shouldShow: true,
        fromVersion: normalizeVersion(lastSeen),
        shouldRecordSilently: false,
      };
    }
    return {
      shouldShow: false,
      fromVersion: null,
      shouldRecordSilently: false,
    };
  }

  if (params.hadPriorInstall) {
    return {
      shouldShow: true,
      fromVersion: null,
      shouldRecordSilently: false,
    };
  }

  return {
    shouldShow: false,
    fromVersion: null,
    shouldRecordSilently: true,
  };
}

export function markVersionSeen(version: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(LAST_SEEN_VERSION_KEY, normalizeVersion(version));
    localStorage.removeItem(JUST_UPDATED_FROM_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function markPendingUpdateFrom(version: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(JUST_UPDATED_FROM_KEY, normalizeVersion(version));
  } catch {
    // Ignore storage errors.
  }
}

export function clearPendingUpdateMarker(): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(JUST_UPDATED_FROM_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function parseUpdateNotesLines(rawBody: string): ParsedUpdateNoteLine[] {
  const lines = rawBody.split(/\r?\n/);
  const result: ParsedUpdateNoteLine[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const strippedBullet = trimmed.replace(/^[-*]\s+/, "").trim();
    if (!strippedBullet) continue;

    const bracketMatch = /^\[(new|improved|fixed)\]\s*(.+)$/i.exec(strippedBullet);
    if (bracketMatch) {
      const kind = bracketMatch[1].toLowerCase() as ChangeKind;
      const text = bracketMatch[2].trim();
      if (text) result.push({ kind, text });
      continue;
    }

    const colonMatch = /^(new|improved|fixed):\s*(.+)$/i.exec(strippedBullet);
    if (colonMatch) {
      const kind = colonMatch[1].toLowerCase() as ChangeKind;
      const text = colonMatch[2].trim();
      if (text) result.push({ kind, text });
      continue;
    }

    result.push({ kind: "note", text: strippedBullet });
  }
  return result;
}
