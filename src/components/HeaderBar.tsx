import { Icon } from "../lib/icons";
import type { ThemeMode } from "../types/studio";

interface HeaderBarProps {
  filename: string | null;
  theme: ThemeMode;
  capturing: boolean;
  onOpen: () => void;
  onPaste: () => void;
  onThemeChange: (theme: ThemeMode) => void;
  onCapture: () => void;
}

export function HeaderBar({
  filename,
  theme,
  capturing,
  onOpen,
  onPaste,
  onThemeChange,
  onCapture,
}: HeaderBarProps) {
  return (
    <header className="studio-header">
      <div className="studio-brand">
        <span className="studio-logo">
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
          aria-pressed={theme === "dark"}
          onClick={() => onThemeChange("dark")}
        >
          <Icon name="moon" size={14} />
          <span>Dark</span>
        </button>
        <button
          type="button"
          className={theme === "light" ? "on" : ""}
          aria-pressed={theme === "light"}
          onClick={() => onThemeChange("light")}
        >
          <Icon name="sun" size={14} />
          <span>Light</span>
        </button>
      </div>
      <button
        type="button"
        className="cta-btn"
        disabled={capturing}
        onClick={onCapture}
        title="Start region or scrolling capture (F9)"
      >
        <Icon name="capture" size={16} />
        <span>{filename ? "Recapture" : "Capture"}</span>
      </button>
    </header>
  );
}
