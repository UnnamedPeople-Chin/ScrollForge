import { beforeEach, describe, expect, it } from "vitest";
import pkg from "../../package.json";
import {
  CHANGELOG_RELEASES,
  JUST_UPDATED_FROM_KEY,
  LAST_SEEN_VERSION_KEY,
  compareSemver,
  detectPostUpdate,
  getChangesSince,
  markPendingUpdateFrom,
  markVersionSeen,
  parseUpdateNotesLines,
  readPriorInstallMarker,
} from "../lib/changelog";

describe("changelog helpers", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps changelog.json newest-first, valid, and synced with package.json", () => {
    expect(CHANGELOG_RELEASES.length).toBeGreaterThanOrEqual(6);
    expect(CHANGELOG_RELEASES[0].version).toBe(pkg.version);

    for (let i = 0; i < CHANGELOG_RELEASES.length; i += 1) {
      const rel = CHANGELOG_RELEASES[i];
      expect(rel.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(rel.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(rel.title.trim().length).toBeGreaterThan(0);
      expect(rel.summary.trim().length).toBeGreaterThan(0);
      expect(rel.changes.length).toBeGreaterThan(0);
      expect(rel.title).not.toMatch(/[\u2014\u2013]/);
      expect(rel.summary).not.toMatch(/[\u2014\u2013]/);

      for (const item of rel.changes) {
        expect(["new", "improved", "fixed"]).toContain(item.kind);
        expect(item.text.trim().length).toBeGreaterThan(0);
        expect(item.text).not.toMatch(/[\u2014\u2013]/);
      }

      if (i > 0) {
        expect(compareSemver(CHANGELOG_RELEASES[i - 1].version, rel.version)).toBe(1);
      }
    }
  });

  it("compares semantic versions accurately", () => {
    expect(compareSemver("0.5.5", "0.5.4")).toBe(1);
    expect(compareSemver("v0.5.5", "0.5.5")).toBe(0);
    expect(compareSemver("0.5.3", "0.5.4")).toBe(-1);
    expect(compareSemver("0.10.0", "0.5.5")).toBe(1);
    expect(compareSemver("0.5.5-rc.1", "0.5.5")).toBe(0);
  });

  it("collects release notes for single-step and multi-version upgrades", () => {
    const single = getChangesSince("0.5.15", "0.5.14");
    expect(single.map((r) => r.version)).toEqual(["0.5.15"]);

    const multi = getChangesSince("0.5.15", "0.5.9");
    expect(multi.map((r) => r.version)).toEqual([
      "0.5.15",
      "0.5.14",
      "0.5.13",
      "0.5.12",
      "0.5.11",
      "0.5.10",
    ]);

    const fallback = getChangesSince("9.9.9", null);
    expect(fallback.map((r) => r.version)).toEqual([CHANGELOG_RELEASES[0].version]);
  });

  it("detects fresh install vs upgrade transitions cleanly", () => {
    // Brand-new install: no storage markers -> stay quiet and record current version.
    expect(readPriorInstallMarker()).toBe(false);
    expect(
      detectPostUpdate({
        currentVersion: "0.5.15",
        hadPriorInstall: false,
      }),
    ).toEqual({
      shouldShow: false,
      fromVersion: null,
      shouldRecordSilently: true,
    });

    // Upgrade from <= 0.5.4 where scrollforge_theme existed without last_seen_version.
    localStorage.setItem("scrollforge_theme", "dark");
    expect(readPriorInstallMarker()).toBe(true);
    expect(
      detectPostUpdate({
        currentVersion: "0.5.15",
        hadPriorInstall: true,
      }),
    ).toEqual({
      shouldShow: true,
      fromVersion: null,
      shouldRecordSilently: false,
    });

    // Upgrade from tracked previous version 0.5.10 -> 0.5.15.
    localStorage.setItem(LAST_SEEN_VERSION_KEY, "0.5.10");
    expect(
      detectPostUpdate({
        currentVersion: "0.5.15",
        hadPriorInstall: true,
      }),
    ).toEqual({
      shouldShow: true,
      fromVersion: "0.5.10",
      shouldRecordSilently: false,
    });

    // Explicit in-app update marker takes priority.
    markPendingUpdateFrom("0.5.9");
    expect(localStorage.getItem(JUST_UPDATED_FROM_KEY)).toBe("0.5.9");
    expect(
      detectPostUpdate({
        currentVersion: "0.5.15",
        hadPriorInstall: true,
      }),
    ).toEqual({
      shouldShow: true,
      fromVersion: "0.5.9",
      shouldRecordSilently: false,
    });

    // After marking seen, subsequent launches stay quiet and clear pending flag.
    markVersionSeen("0.5.15");
    expect(localStorage.getItem(JUST_UPDATED_FROM_KEY)).toBeNull();
    expect(
      detectPostUpdate({
        currentVersion: "0.5.15",
        hadPriorInstall: true,
      }),
    ).toEqual({
      shouldShow: false,
      fromVersion: null,
      shouldRecordSilently: false,
    });
  });

  it("parses structured and plain updater notes lines", () => {
    const body = [
      "Release summary line",
      "- [New] Auto What's New dialog",
      "* [Improved] Faster preview rendering",
      "- [Fixed] Gap detection on busy chats",
      "Fixed: Legacy prefix format",
    ].join("\n");

    expect(parseUpdateNotesLines(body)).toEqual([
      { kind: "note", text: "Release summary line" },
      { kind: "new", text: "Auto What's New dialog" },
      { kind: "improved", text: "Faster preview rendering" },
      { kind: "fixed", text: "Gap detection on busy chats" },
      { kind: "fixed", text: "Legacy prefix format" },
    ]);
  });
});
