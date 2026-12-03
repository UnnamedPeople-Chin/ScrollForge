import { useEffect, useState } from "react";
import { Icon } from "../lib/icons";
import { isTauriRuntime, pickExportDirDialog } from "../lib/tauriApi";
import type { AppSettings, AutoScrollSpeed } from "../types/studio";

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  resolvedDefaultDir: string | null;
  saving?: boolean;
  onClose: () => void;
  onSave: (next: AppSettings) => Promise<void> | void;
  onOpenFolder: (dir: string) => void;
}

const SPEED_OPTIONS: Array<{ value: AutoScrollSpeed; label: string }> = [
  { value: "slow", label: "Slow" },
  { value: "normal", label: "Normal" },
  { value: "fast", label: "Fast" },
];

export function SettingsModal({
  open,
  settings,
  resolvedDefaultDir,
  saving = false,
  onClose,
  onSave,
  onOpenFolder,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);

  useEffect(() => {
    if (open) {
      setDraft(settings);
    }
  }, [open, settings]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const activeDir = draft.default_export_dir ?? resolvedDefaultDir;
  const folderDisplay = draft.default_export_dir
    ? draft.default_export_dir
    : resolvedDefaultDir
      ? `${resolvedDefaultDir} (default)`
      : "Pictures\\ScrollForge (default)";

  const handleBrowse = async () => {
    const picked = await pickExportDirDialog(activeDir);
    if (picked) {
      setDraft((prev) => ({ ...prev, default_export_dir: picked }));
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <Icon name="settings" size={16} />
            <h2 id="settings-modal-title" className="modal-title">
              Settings
            </h2>
          </div>
          <button
            type="button"
            className="toast-close"
            aria-label="Close settings"
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="modal-body">
          <div className="setting-group">
            <div className="setting-label">Default export folder</div>
            <div className="setting-path-row">
              <span className="setting-path mono" title={folderDisplay}>
                {folderDisplay}
              </span>
              <button
                type="button"
                className="opt-btn sm"
                disabled={!isTauriRuntime() || saving}
                onClick={() => void handleBrowse()}
              >
                Browse
              </button>
              <button
                type="button"
                className="opt-btn sm"
                disabled={!draft.default_export_dir || saving}
                onClick={() => setDraft((prev) => ({ ...prev, default_export_dir: null }))}
              >
                Reset
              </button>
              {activeDir && (
                <button
                  type="button"
                  className="opt-btn sm"
                  disabled={!isTauriRuntime() || saving}
                  onClick={() => onOpenFolder(activeDir)}
                >
                  Open
                </button>
              )}
            </div>
          </div>

          <div className="setting-row">
            <div>
              <div className="setting-label">Auto-scroll speed</div>
              <div className="setting-desc">Wheel step distance and tick interval</div>
            </div>
            <div className="shape-seg" role="radiogroup" aria-label="Auto-scroll speed">
              {SPEED_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={draft.auto_scroll_speed === opt.value}
                  className={draft.auto_scroll_speed === opt.value ? "on" : ""}
                  style={{ width: "auto", padding: "0 10px" }}
                  onClick={() => setDraft((prev) => ({ ...prev, auto_scroll_speed: opt.value }))}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="setting-row">
            <div>
              <div className="setting-label">Stitch match sensitivity</div>
              <div className="setting-desc">Minimum correlation confidence for frame overlap</div>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="range"
                className="setting-slider"
                min={0.6}
                max={0.92}
                step={0.02}
                aria-label="Stitch match sensitivity"
                value={draft.stitch_min_confidence}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    stitch_min_confidence: Number.parseFloat(e.target.value),
                  }))
                }
              />
              <span className="mono text-[11px]" style={{ color: "var(--tx)", minWidth: 36 }}>
                {draft.stitch_min_confidence.toFixed(2)}
              </span>
            </div>
          </div>

          <div className="setting-row">
            <div>
              <div className="setting-label">Launch on Windows startup</div>
              <div className="setting-desc">Start minimized in the notification tray</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.launch_on_startup}
              aria-label="Launch on Windows startup"
              className={`switch-btn ${draft.launch_on_startup ? "on" : ""}`}
              onClick={() =>
                setDraft((prev) => ({ ...prev, launch_on_startup: !prev.launch_on_startup }))
              }
            >
              <span className="switch-knob" />
            </button>
          </div>

          <div className="setting-group">
            <div className="setting-label">Capture hotkeys</div>
            <div className="shortcut-grid">
              <div className="shortcut-item">
                <span>Region / scroll capture</span>
                <span className="flex items-center gap-1">
                  <kbd className="kbd">F9</kbd>
                  <kbd className="kbd">Ctrl+Alt+S</kbd>
                </span>
              </div>
              <div className="shortcut-item">
                <span>Finish &amp; stitch</span>
                <kbd className="kbd">F10</kbd>
              </div>
              <div className="shortcut-item">
                <span>Cancel active capture</span>
                <kbd className="kbd">Esc x2</kbd>
              </div>
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <button type="button" className="opt-btn" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="opt-btn pri"
            disabled={saving}
            onClick={() => void onSave(draft)}
          >
            {saving ? "Saving..." : "Save settings"}
          </button>
        </div>
      </div>
    </div>
  );
}
