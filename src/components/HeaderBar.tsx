import { useEffect, useRef, useState } from "react";
import { BrandMark, Icon } from "../lib/icons";
import { useAnimatedMount, useSlidingIndicator } from "../lib/motion";
import { captureLabel } from "./EmptyState";
import type { RecentCaptureEntry, ThemeMode, UpdateStatus } from "../types/studio";

interface HeaderBarProps {
  filename: string | null;
  theme: ThemeMode;
  capturing: boolean;
  captureHotkey: string;
  recentCaptures: RecentCaptureEntry[];
  updateStatus?: UpdateStatus;
  updateVersion?: string | null;
  updateProgress?: number | null;
  hasUnsavedEdits?: boolean;
  onOpen: () => void;
  onOpenRecent: (entry: RecentCaptureEntry) => void;
  onClearRecent: () => void;
  onPaste: () => void;
  onThemeChange: (theme: ThemeMode) => void;
  onOpenSettings: (focusUpdates?: boolean) => void;
  onCapture: () => void;
}

export function HeaderBar({
  filename,
  theme,
  capturing,
  captureHotkey,
  recentCaptures,
  updateStatus = "idle",
  updateVersion = null,
  updateProgress = null,
  hasUnsavedEdits = false,
  onOpen,
  onOpenRecent,
  onClearRecent,
  onPaste,
  onThemeChange,
  onOpenSettings,
  onCapture,
}: HeaderBarProps) {
  const [recentOpen, setRecentOpen] = useState(false);
  const recentMount = useAnimatedMount(recentOpen, 140);
  const recentWrapRef = useRef<HTMLDivElement>(null);
  const recentTriggerRef = useRef<HTMLButtonElement>(null);
  const themeSwitchRef = useRef<HTMLDivElement>(null);
  const themePill = useSlidingIndicator(themeSwitchRef, theme, true);

  useEffect(() => {
    if (!recentOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (recentWrapRef.current && !recentWrapRef.current.contains(e.target as Node)) {
        setRecentOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setRecentOpen(false);
        recentTriggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [recentOpen]);

  const menuItems = recentCaptures.slice(0, 8);

  return (
    <header className="studio-header">
      <div className="studio-brand">
        <span className="studio-logo" aria-hidden="true">
          <BrandMark size={24} />
        </span>
        <span>ScrollForge</span>
      </div>
      <span className="studio-filename mono" title={filename ?? "No capture"}>
        <span className="truncate">{filename ?? "No capture"}</span>
        {filename && hasUnsavedEdits && (
          <span
            className="unsaved-dot"
            aria-label="Unsaved annotations"
            title="Unsaved annotations"
          />
        )}
      </span>
      <span className="flex-1" />
      <button
        type="button"
        className="ghost-btn"
        onClick={onOpen}
        title="Open image (Ctrl+O)"
      >
        <Icon name="open" size={16} />
        <span>Open</span>
      </button>

      <div className="relative inline-flex" ref={recentWrapRef}>
        <button
          ref={recentTriggerRef}
          type="button"
          className={`ghost-btn ${recentOpen ? "on" : ""}`}
          aria-expanded={recentOpen}
          aria-haspopup="menu"
          title="Recent captures"
          onClick={() => setRecentOpen((prev) => !prev)}
        >
          <Icon name="history" size={16} />
          <span>Recent</span>
        </button>

        {recentMount.mounted && (
          <div
            className="dock-menu align-right recent-popover"
            data-state={recentMount.state}
            role="menu"
            aria-label="Recent captures"
          >
            {menuItems.length === 0 ? (
              <div className="recent-empty-menu">
                No recent captures yet. Capture or open an image to build history.
              </div>
            ) : (
              <>
                <div className="recent-menu-list">
                  {menuItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      className="dock-menu-item recent-menu-item"
                      onClick={() => {
                        setRecentOpen(false);
                        onOpenRecent(item);
                      }}
                    >
                      <img
                        src={`data:image/jpeg;base64,${item.thumb_base64}`}
                        alt=""
                        width={34}
                        height={22}
                        className="recent-menu-thumb"
                      />
                      <span className="recent-menu-text">
                        <span className="recent-menu-name">{captureLabel(item.filename)}</span>
                        <span className="mono recent-menu-dim">
                          {item.width}x{item.height}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
                <div className="recent-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    setRecentOpen(false);
                    onClearRecent();
                  }}
                >
                  <Icon name="trash" size={14} />
                  <span>Clear recent history</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        className="ghost-btn"
        onClick={onPaste}
        title="Paste clipboard image (Ctrl+V)"
      >
        <Icon name="paste" size={16} />
        <span>Paste</span>
      </button>
      <div
        ref={themeSwitchRef}
        className="theme-switch"
        data-pill-ready={themePill.ready ? "true" : undefined}
        role="group"
        aria-label="Theme"
      >
        {themePill.ready && themePill.style && (
          <span
            className={`sliding-pill ${themePill.animated ? "is-animated" : ""}`}
            style={themePill.style}
            aria-hidden="true"
          />
        )}
        <button
          type="button"
          data-pill-key="dark"
          className={theme === "dark" ? "on" : ""}
          aria-label="Dark"
          aria-pressed={theme === "dark"}
          title="Dark theme"
          onClick={() => onThemeChange("dark")}
        >
          <Icon name="moon" size={14} />
        </button>
        <button
          type="button"
          data-pill-key="light"
          className={theme === "light" ? "on" : ""}
          aria-label="Light"
          aria-pressed={theme === "light"}
          title="Light theme"
          onClick={() => onThemeChange("light")}
        >
          <Icon name="sun" size={14} />
        </button>
      </div>

      {updateVersion &&
        (updateStatus === "available" ||
          updateStatus === "downloading" ||
          updateStatus === "ready") && (
          <button
            type="button"
            className={`update-pill ${updateStatus === "ready" ? "is-ready" : ""}`}
            title={
              updateStatus === "ready"
                ? `ScrollForge v${updateVersion} ready to install`
                : updateStatus === "downloading"
                  ? `Downloading ScrollForge v${updateVersion}`
                  : `Update v${updateVersion} available`
            }
            onClick={() => onOpenSettings(true)}
          >
            {updateStatus === "downloading" ? (
              <span className="btn-spinner" aria-hidden="true" />
            ) : (
              <Icon name="download" size={14} />
            )}
            <span>
              {updateStatus === "downloading"
                ? `Updating v${updateVersion}${updateProgress !== null ? ` (${updateProgress}%)` : "..."}`
                : updateStatus === "ready"
                  ? `Restart v${updateVersion}`
                  : `Update v${updateVersion}`}
            </span>
          </button>
        )}

      <button
        type="button"
        className="ghost-btn icon-only relative"
        aria-label="Settings"
        title="Settings (Ctrl+,)"
        onClick={() => onOpenSettings(false)}
      >
        <Icon name="settings" size={16} />
        {(updateStatus === "available" || updateStatus === "ready") && (
          <span className="settings-badge-dot" aria-hidden="true" />
        )}
      </button>
      <i className="header-sep" aria-hidden="true" />
      <button
        type="button"
        className="cta-btn"
        disabled={capturing}
        onClick={onCapture}
        title={`Start capture (${captureHotkey})`}
      >
        <Icon name="capture" size={16} />
        <span>{filename ? "Recapture" : "Capture"}</span>
        <kbd className="kbd kbd-onacc" aria-hidden="true">
          {captureHotkey}
        </kbd>
      </button>
    </header>
  );
}
