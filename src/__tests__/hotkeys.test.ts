import { describe, expect, it } from "vitest";
import { formatHotkeyFromEvent, matchesHotkeyEvent } from "../lib/hotkeys";

function fakeKeyEvent(init: KeyboardEventInit & { code?: string }): KeyboardEvent {
  return new KeyboardEvent("keydown", init);
}

describe("hotkey helpers", () => {
  it("ignores standalone modifier keys", () => {
    expect(formatHotkeyFromEvent(fakeKeyEvent({ key: "Control", ctrlKey: true }))).toBeNull();
    expect(formatHotkeyFromEvent(fakeKeyEvent({ key: "Shift", shiftKey: true }))).toBeNull();
  });

  it("formats valid F-keys and modifier combos deterministically", () => {
    const f9 = formatHotkeyFromEvent(fakeKeyEvent({ key: "F9", code: "F9" }));
    expect(f9).toEqual({ ok: true, spec: "F9" });

    const combo = formatHotkeyFromEvent(
      fakeKeyEvent({ key: "x", code: "KeyX", ctrlKey: true, shiftKey: true }),
    );
    expect(combo).toEqual({ ok: true, spec: "Ctrl+Shift+X" });
  });

  it("rejects reserved keys and unmodified letters", () => {
    const f10 = formatHotkeyFromEvent(fakeKeyEvent({ key: "F10", code: "F10" }));
    expect(f10 && !f10.ok ? f10.error : "").toContain("F10");

    const bareLetter = formatHotkeyFromEvent(fakeKeyEvent({ key: "a", code: "KeyA" }));
    expect(bareLetter && !bareLetter.ok ? bareLetter.error : "").toContain("Ctrl, Alt, or Win");
  });

  it("matches KeyboardEvents against saved hotkey specs", () => {
    const ev = fakeKeyEvent({ key: "S", code: "KeyS", ctrlKey: true, altKey: true });
    expect(matchesHotkeyEvent(ev, "Ctrl+Alt+S")).toBe(true);
    expect(matchesHotkeyEvent(ev, "Ctrl+Shift+S")).toBe(false);
    expect(matchesHotkeyEvent(fakeKeyEvent({ key: "F9" }), "F9")).toBe(true);
  });
});
