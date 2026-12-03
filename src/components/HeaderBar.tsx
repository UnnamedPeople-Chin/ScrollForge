import { Icon } from "../lib/icons";
import type { ThemeMode } from "../types/studio";

interface HeaderBarProps {
  filename: string | null;
  theme: ThemeMode;
  capturing: boolean;
  onOpen: () => void;
  onPaste: () => void;
  onThemeChange: (theme: ThemeMode) => void;
  onOpenSettings: () => void;
  onCapture: () => void;
}

export function HeaderBar({
  filename,
  theme,
  capturing,
  onOpen,
  onPaste,
  onThemeChange,
  onOpenSettings,
  onCapture,
}: HeaderBarProps) {
  return (
    <header className="studio-header">
      <div className="studio-brand">
        <span className="studio-logo" aria-hidden="true">
          <Icon name="capture" size={14} />
        </span>
        <span>ScrollForge</span>
      </div>
      <span className="studio-filename mono" title={filename ?? "No capture"}>
        {filename ?? "No capture"}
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
      <button
        type="button"
        className="ghost-btn"
        onClick={onPaste}
        title="Paste clipboard image (Ctrl+V)"
      >
        <Icon name="paste" size={16} />
        <span>Paste</span>
      </button>
      <div className="theme-switch" role="group" aria-label="Theme">
        <button
          type="button"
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
          className={theme === "light" ? "on" : ""}
          aria-label="Light"
          aria-pressed={theme === "light"}
          title="Light theme"
          onClick={() => onThemeChange("light")}
        >
          <Icon name="sun" size={14} />
        </button>
      </div>
      <button
        type="button"
        className="ghost-btn icon-only"
        aria-label="Settings"
        title="Settings (Ctrl+,)"
        onClick={onOpenSettings}
      >
        <Icon name="settings" size={16} />
      </button>
      <i className="header-sep" aria-hidden="true" />
      <button
        type="button"
        className="cta-btn"
        disabled={capturing}
        onClick={onCapture}
        title="Start capture (Ctrl+Alt+S or F9)"
      >
        <Icon name="capture" size={16} />
        <span>{filename ? "Recapture" : "Capture"}</span>
        <kbd className="kbd kbd-onacc" aria-hidden="true">
          F9
        </kbd>
      </button>
    </header>
  );
}
