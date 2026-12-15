import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BrandMark, Icon } from "../lib/icons";
import {
  closeTrayMenu,
  getSettings,
  getTrayMenuState,
  listenEvent,
  runTrayAction,
  updateSettings,
} from "../lib/tauriApi";
import type {
  AppSettings,
  ThemeMode,
  TrayAction,
  TrayMenuDirection,
  TrayMenuStatePayload,
} from "../types/studio";

function applyOverlayTheme(nextTheme: ThemeMode) {
  document.documentElement.classList.add("theme-switching");
  document.documentElement.dataset.theme = nextTheme;
  void document.body.offsetHeight;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      document.documentElement.classList.remove("theme-switching");
    });
  });
  try {
    localStorage.setItem("scrollforge_theme", nextTheme);
  } catch {
    // ignore
  }
}

export function TrayMenuView() {
  const [seq, setSeq] = useState<number>(1);
  const [visible, setVisible] = useState<boolean>(true);
  const [direction, setDirection] = useState<TrayMenuDirection>("up");
  const [theme, setTheme] = useState<ThemeMode>(() =>
    document.documentElement.dataset.theme === "light" ? "light" : "dark",
  );
  const [hotkey, setHotkey] = useState<string>("F9");
  const [hotkeyAlt, setHotkeyAlt] = useState<string>("F8");
  const [ocrHotkey, setOcrHotkey] = useState<string>("Ctrl+Alt+O");
  const [replaceWinShiftS, setReplaceWinShiftS] = useState<boolean>(false);
  const [replacePrintScreen, setReplacePrintScreen] = useState<boolean>(false);
  const [version, setVersion] = useState<string>("0.5.12");
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [updateReady, setUpdateReady] = useState<boolean>(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef<boolean>(false);
  const visibleRef = useRef<boolean>(true);
  const closingTimerRef = useRef<number | null>(null);

  const clearClosingTimer = useCallback(() => {
    if (closingTimerRef.current !== null) {
      window.clearTimeout(closingTimerRef.current);
      closingTimerRef.current = null;
    }
  }, []);

  const markClosing = useCallback(() => {
    clearClosingTimer();
    closingRef.current = true;
    visibleRef.current = false;
    setVisible(false);
    closingTimerRef.current = window.setTimeout(() => {
      closingRef.current = false;
      closingTimerRef.current = null;
    }, 180);
  }, [clearClosingTimer]);

  const applyOpenState = useCallback(
    (st: TrayMenuStatePayload) => {
      clearClosingTimer();
      closingRef.current = false;
      visibleRef.current = true;
      const nextTheme: ThemeMode = st.theme === "light" ? "light" : "dark";
      setSeq(st.seq || 1);
      setDirection(st.direction || "up");
      setTheme(nextTheme);
      setHotkey(st.capture_hotkey || "F9");
      setHotkeyAlt(st.capture_hotkey_alt || "");
      setOcrHotkey(st.ocr_hotkey || "");
      setReplaceWinShiftS(Boolean(st.replace_win_shift_s));
      setReplacePrintScreen(Boolean(st.replace_print_screen));
      setVersion(st.version || "0.5.12");
      setUpdateVersion(st.update_version ?? null);
      setUpdateReady(Boolean(st.update_ready && st.update_version));
      applyOverlayTheme(nextTheme);
      setVisible(true);
    },
    [clearClosingTimer],
  );

  useEffect(() => {
    document.documentElement.dataset.overlay = "transparent";
    let disposed = false;
    let unlistenOpen: (() => void) | null = null;
    let unlistenClose: (() => void) | null = null;
    let unlistenSettings: (() => void) | null = null;
    let unlistenUpdate: (() => void) | null = null;

    void getTrayMenuState()
      .then((st) => {
        if (disposed || closingRef.current) return;
        applyOpenState(st);
      })
      .catch(() => {});

    void listenEvent<TrayMenuStatePayload>("tray-menu-open", (payload) => {
      if (disposed) return;
      applyOpenState(payload);
      requestAnimationFrame(() => {
        const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
        first?.focus();
      });
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenOpen = fn;
      })
      .catch(() => {});

    void listenEvent<void>("tray-menu-close", () => {
      if (!disposed) markClosing();
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenClose = fn;
      })
      .catch(() => {});

    void listenEvent<AppSettings>("settings-updated", (next) => {
      if (disposed) return;
      const nextTheme: ThemeMode = next.theme === "light" ? "light" : "dark";
      setTheme(nextTheme);
      setHotkey(next.capture_hotkey || "F9");
      setHotkeyAlt(next.capture_hotkey_alt || "");
      setOcrHotkey(next.ocr_hotkey || "");
      setReplaceWinShiftS(Boolean(next.replace_win_shift_s));
      setReplacePrintScreen(Boolean(next.replace_print_screen));
      applyOverlayTheme(nextTheme);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenSettings = fn;
      })
      .catch(() => {});

    void listenEvent<{ version: string | null; ready: boolean }>(
      "tray-update-status",
      (payload) => {
        if (disposed) return;
        setUpdateVersion(payload.version ?? null);
        setUpdateReady(Boolean(payload.ready && payload.version));
      },
    )
      .then((fn) => {
        if (disposed) fn();
        else unlistenUpdate = fn;
      })
      .catch(() => {});

    const onWindowBlur = () => {
      clearClosingTimer();
      closingRef.current = false;
    };

    const onWindowFocus = () => {
      if (disposed || closingRef.current || visibleRef.current) return;
      void getTrayMenuState()
        .then((st) => {
          if (disposed || closingRef.current) return;
          applyOpenState(st);
        })
        .catch(() => {});
    };

    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);

    return () => {
      disposed = true;
      clearClosingTimer();
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("focus", onWindowFocus);
      unlistenOpen?.();
      unlistenClose?.();
      unlistenSettings?.();
      unlistenUpdate?.();
    };
  }, [applyOpenState, clearClosingTimer, markClosing]);

  const handleClose = useCallback(() => {
    markClosing();
    void closeTrayMenu().catch(() => {});
  }, [markClosing]);

  const handleAction = useCallback(
    (action: TrayAction) => {
      markClosing();
      void runTrayAction(action).catch(() => {});
    },
    [markClosing],
  );

  const handleToggleTheme = useCallback(async () => {
    const nextTheme: ThemeMode = theme === "dark" ? "light" : "dark";
    setTheme(nextTheme);
    applyOverlayTheme(nextTheme);
    try {
      const current = await getSettings();
      await updateSettings({ ...current, theme: nextTheme });
    } catch {
      // ignore if outside desktop runtime
    }
  }, [theme]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleClose]);

  const handleMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    );
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(idx + 1) % items.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  const snapBadge = replaceWinShiftS
    ? "Win+Shift+S"
    : hotkeyAlt
      ? hotkeyAlt
      : replacePrintScreen
        ? "PrtSc"
        : "";

  return (
    <div
      className="tray-shell"
      onContextMenu={(e) => {
        e.preventDefault();
      }}
    >
      <div
        key={seq}
        className="tray-card"
        data-state={visible ? "open" : "closed"}
        data-dir={direction}
      >
        <div className="tray-head">
          <div className="tray-brand">
            <span className="tray-logo" aria-hidden="true">
              <BrandMark size={22} />
            </span>
            <span className="tray-brand-name">ScrollForge</span>
            <span className="tray-ver mono">v{version}</span>
          </div>
          <button
            type="button"
            className="tray-theme-btn"
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            onClick={() => void handleToggleTheme()}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={14} />
          </button>
        </div>

        <div
          ref={menuRef}
          className="tray-list"
          role="menu"
          aria-label="ScrollForge tray menu"
          onKeyDown={handleMenuKeyDown}
        >
          <button
            type="button"
            role="menuitem"
            className="tray-item is-primary"
            style={{ "--row-i": 0 } as CSSProperties}
            title={`Scroll Capture (${hotkey})`}
            onClick={() => handleAction("capture_scroll")}
          >
            <Icon name="scroll" size={15} />
            <span>Scroll Capture</span>
            <kbd className="kbd kbd-onacc tray-kbd" aria-hidden="true">
              {hotkey}
            </kbd>
          </button>

          <button
            type="button"
            role="menuitem"
            className="tray-item"
            style={{ "--row-i": 1 } as CSSProperties}
            title={snapBadge ? `Snap Capture (${snapBadge})` : "Snap Capture"}
            onClick={() => handleAction("capture_snap")}
          >
            <Icon name="snap" size={15} />
            <span>Snap Capture</span>
            {snapBadge && (
              <kbd className="kbd tray-kbd" aria-hidden="true">
                {snapBadge}
              </kbd>
            )}
          </button>

          <button
            type="button"
            role="menuitem"
            className="tray-item"
            style={{ "--row-i": 2 } as CSSProperties}
            title={ocrHotkey ? `Quick OCR (${ocrHotkey})` : "Quick OCR"}
            onClick={() => handleAction("capture_ocr")}
          >
            <Icon name="ocr" size={15} />
            <span>Quick OCR</span>
            {ocrHotkey && (
              <kbd className="kbd tray-kbd" aria-hidden="true">
                {ocrHotkey}
              </kbd>
            )}
          </button>

          <button
            type="button"
            role="menuitem"
            className="tray-item"
            style={{ "--row-i": 3 } as CSSProperties}
            onClick={() => handleAction("open_studio")}
          >
            <Icon name="studio" size={15} />
            <span>Open Studio</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="tray-item"
            style={{ "--row-i": 4 } as CSSProperties}
            onClick={() => handleAction("open_export_folder")}
          >
            <Icon name="folder" size={15} />
            <span>Open export folder</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="tray-item"
            style={{ "--row-i": 5 } as CSSProperties}
            onClick={() => handleAction("open_settings")}
          >
            <Icon name="settings" size={15} />
            <span>Settings</span>
            <kbd className="kbd tray-kbd" aria-hidden="true">
              Ctrl+,
            </kbd>
          </button>

          {updateVersion && (
            <button
              type="button"
              role="menuitem"
              className={`tray-item is-update ${updateReady ? "is-ready" : ""}`}
              style={{ "--row-i": 6 } as CSSProperties}
              onClick={() => handleAction("install_update")}
            >
              <Icon name="download" size={15} />
              <span>
                {updateReady
                  ? `Restart to update v${updateVersion}`
                  : `Update v${updateVersion} available`}
              </span>
            </button>
          )}

          <div className="tray-sep" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="tray-item is-danger"
            style={{ "--row-i": updateVersion ? 7 : 6 } as CSSProperties}
            onClick={() => handleAction("quit")}
          >
            <Icon name="close" size={15} />
            <span>Quit ScrollForge</span>
          </button>
        </div>
      </div>
    </div>
  );
}
