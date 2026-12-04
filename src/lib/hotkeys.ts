const MODIFIER_KEYS = new Set(["control", "alt", "shift", "meta", "os"]);

export interface HotkeyParseResult {
  ok: true;
  spec: string;
}

export interface HotkeyParseError {
  ok: false;
  error: string;
}

function normalizeTriggerKey(e: KeyboardEvent): { key: string; requiresMod: boolean; reserved?: string } | null {
  const code = e.code || "";
  const rawKey = e.key || "";

  const codeFn = /^F([1-9]|1[0-2])$/i.exec(code);
  const keyFn = /^F([1-9]|1[0-2])$/i.exec(rawKey);
  const fnMatch = codeFn ?? keyFn;
  if (fnMatch) {
    const n = Number(fnMatch[1]);
    if (n === 10) {
      return { key: "F10", requiresMod: false, reserved: "F10 is reserved for Finish & Stitch" };
    }
    return { key: `F${n}`, requiresMod: false };
  }

  if (rawKey === "Escape" || code === "Escape") {
    return { key: "Escape", requiresMod: false, reserved: "Escape is reserved for canceling capture" };
  }

  if (code === "PrintScreen" || rawKey === "PrintScreen") {
    return { key: "PrintScreen", requiresMod: false };
  }
  if (code === "Pause" || rawKey === "Pause") {
    return { key: "Pause", requiresMod: false };
  }
  if (code === "Insert" || rawKey === "Insert") {
    return { key: "Insert", requiresMod: true };
  }
  if (code === "Delete" || rawKey === "Delete") {
    return { key: "Delete", requiresMod: true };
  }
  if (code === "Home" || rawKey === "Home") {
    return { key: "Home", requiresMod: true };
  }
  if (code === "End" || rawKey === "End") {
    return { key: "End", requiresMod: true };
  }
  if (code === "PageUp" || rawKey === "PageUp") {
    return { key: "PageUp", requiresMod: true };
  }
  if (code === "PageDown" || rawKey === "PageDown") {
    return { key: "PageDown", requiresMod: true };
  }
  if (code === "Space" || rawKey === " ") {
    return { key: "Space", requiresMod: true };
  }

  const codeLetter = /^Key([A-Z])$/i.exec(code);
  if (codeLetter) {
    return { key: codeLetter[1].toUpperCase(), requiresMod: true };
  }
  const codeDigit = /^(?:Digit|Numpad)([0-9])$/i.exec(code);
  if (codeDigit) {
    return { key: codeDigit[1], requiresMod: true };
  }

  if (rawKey.length === 1) {
    const up = rawKey.toUpperCase();
    if ((up >= "A" && up <= "Z") || (up >= "0" && up <= "9")) {
      return { key: up, requiresMod: true };
    }
  }

  return null;
}

export function formatHotkeyFromEvent(
  e: KeyboardEvent,
): HotkeyParseResult | HotkeyParseError | null {
  if (MODIFIER_KEYS.has((e.key || "").toLowerCase())) {
    return null;
  }

  const mapped = normalizeTriggerKey(e);
  if (!mapped) {
    return { ok: false, error: "Press a letter, number, or F1 to F12 key (except F10)." };
  }
  if (mapped.reserved) {
    return { ok: false, error: mapped.reserved };
  }

  const hasNonShiftMod = e.ctrlKey || e.altKey || e.metaKey;
  if (mapped.requiresMod && !hasNonShiftMod) {
    return { ok: false, error: `Include Ctrl, Alt, or Win with ${mapped.key}.` };
  }

  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Win");
  parts.push(mapped.key);

  return { ok: true, spec: parts.join("+") };
}

export function matchesHotkeyEvent(e: KeyboardEvent, spec: string): boolean {
  const trimmed = spec.trim();
  if (!trimmed) return false;

  const parts = trimmed.split("+").map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0) return false;

  const expectCtrl = parts.includes("ctrl") || parts.includes("control");
  const expectAlt = parts.includes("alt");
  const expectShift = parts.includes("shift");
  const expectWin = parts.includes("win") || parts.includes("meta") || parts.includes("super");
  const trigger = parts[parts.length - 1];

  if (
    e.ctrlKey !== expectCtrl ||
    e.altKey !== expectAlt ||
    e.shiftKey !== expectShift ||
    e.metaKey !== expectWin
  ) {
    return false;
  }

  const mapped = normalizeTriggerKey(e);
  if (!mapped) return false;
  return mapped.key.toLowerCase() === trigger;
}
