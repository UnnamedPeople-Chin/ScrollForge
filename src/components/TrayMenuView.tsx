import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../lib/icons";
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
  const [hotkeyAlt, setHotkeyAlt] = useState<string>("Ctrl+Alt+S");
  const [version, setVersion] = useState<string>("0.5.1");
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.documentElement.dataset.overlay = "transparent";
    let disposed = false;
    let unlistenOpen: (() => void) | null = null;
    let unlistenClose: (() => void) | null = null;
    let unlistenSettings: (() => void) | null = null;

    void getTrayMenuState()
      .then((st) => {
        if (disposed) return;
        const nextTheme: ThemeMode = st.theme === "light" ? "light" : "dark";
        setSeq(st.seq || 1);
        setDirection(st.direction || "up");
        setTheme(nextTheme);
        setHotkey(st.capture_hotkey || "F9");
        setHotkeyAlt(st.capture_hotkey_alt || "");
        setVersion(st.version || "0.5.1");
        applyOverlayTheme(nextTheme);
      })
      .catch(() => {});

    void listenEvent<TrayMenuStatePayload>("tray-menu-open", (payload) => {
      if (disposed) return;
      const nextTheme: ThemeMode = payload.theme === "light" ? "light" : "dark";
      setSeq(payload.seq);
      setDirection(payload.direction || "up");
      setTheme(nextTheme);
      setHotkey(payload.capture_hotkey || "F9");
      setHotkeyAlt(payload.capture_hotkey_alt || "");
      setVersion(payload.version || "0.5.1");
      applyOverlayTheme(nextTheme);
      setVisible(true);
      requestAnimationFrame(() => {
        const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
        first?.focus();
      });
    }).then((fn) => {
      if (disposed) fn();
      else unlistenOpen = fn;
    });

    void listenEvent<void>("tray-menu-close", () => {
      if (!disposed) setVisible(false);
    }).then((fn) => {
      if (disposed) fn();
      else unlistenClose = fn;
    });

    void listenEvent<AppSettings>("settings-updated", (next) => {
      if (disposed) return;
      const nextTheme: ThemeMode = next.theme === "light" ? "light" : "dark";
      setTheme(nextTheme);
      setHotkey(next.capture_hotkey || "F9");
      setHotkeyAlt(next.capture_hotkey_alt || "");
      applyOverlayTheme(nextTheme);
    }).then((fn) => {
      if (disposed) fn();
      else unlistenSettings = fn;
    });

    return () => {
      disposed = true;
      unlistenOpen?.();
      unlistenClose?.();
      unlistenSettings?.();
    };
  }, []);

  const handleClose = useCallback(() => {
    setVisible(false);
    void closeTrayMenu().catch(() => {});
  }, []);

  const handleAction = useCallback((action: TrayAction) => {
    setVisible(false);
    void runTrayAction(action).catch(() => {});
  }, []);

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

  const hotkeyTooltip = hotkeyAlt ? `${hotkey} or ${hotkeyAlt}` : hotkey;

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
              <Icon name="capture" size={13} />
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
            title={`Capture Area / Scroll (${hotkeyTooltip})`}
            onClick={() => handleAction("capture")}
          >
            <Icon name="capture" size={15} />
            <span>Capture Area / Scroll</span>
            <kbd className="kbd kbd-onacc tray-kbd" aria-hidden="true">
              {hotkey}
            </kbd>
          </button>

          <button
            type="button"
            role="menuitem"
            className="tray-item"
            style={{ "--row-i": 1 } as CSSProperties}
            onClick={() => handleAction("open_studio")}
          >
            <Icon name="studio" size={15} />
            <span>Open Studio</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="tray-item"
            style={{ "--row-i": 2 } as CSSProperties}
            onClick={() => handleAction("open_export_folder")}
          >
            <Icon name="folder" size={15} />
            <span>Open export folder</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="tray-item"
            style={{ "--row-i": 3 } as CSSProperties}
            onClick={() => handleAction("open_settings")}
          >
            <Icon name="settings" size={15} />
            <span>Settings</span>
            <kbd className="kbd tray-kbd" aria-hidden="true">
              Ctrl+,
            </kbd>
          </button>

          <div className="tray-sep" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="tray-item is-danger"
            style={{ "--row-i": 4 } as CSSProperties}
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
