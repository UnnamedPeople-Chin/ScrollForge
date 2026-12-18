import { useEffect, useRef, useState } from "react";
import { parseUpdateNotesLines, type ChangeKind } from "../lib/changelog";
import { formatHotkeyFromEvent } from "../lib/hotkeys";
import { Icon } from "../lib/icons";
import {
  useAnimatedMount,
  useModalFocusTrap,
  useSlidingIndicator,
} from "../lib/motion";
import { isTauriRuntime, pickExportDirDialog } from "../lib/tauriApi";
import type {
  AppSettings,
  AutoScrollSpeed,
  AutoUpdateMode,
  SnapAfterCapture,
  TrayClickAction,
  UpdateInfo,
  UpdateStatus,
} from "../types/studio";
import { formatRelativeTime } from "./EmptyState";

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  resolvedDefaultDir: string | null;
  appVersion: string;
  updateStatus: UpdateStatus;
  updateInfo: UpdateInfo | null;
  updateError: string | null;
  updateProgress: number | null;
  lastUpdateCheckAt?: number | null;
  hasUnsavedEdits?: boolean;
  confirmRestartUpdate?: boolean;
  saving?: boolean;
  saveError?: string | null;
  initialSection?: "general" | "updates";
  onClose: () => void;
  onSave: (next: AppSettings) => Promise<void> | void;
  onOpenFolder: (dir: string) => void;
  onCheckUpdates: () => void;
  onInstallUpdate: () => void;
  onCancelRestartConfirm?: () => void;
  onConfirmRestartUpdate?: () => void;
  onOpenReleases: () => void;
  onOpenChangelog: () => void;
}

const SPEED_OPTIONS: Array<{ value: AutoScrollSpeed; label: string }> = [
  { value: "slow", label: "Slow" },
  { value: "normal", label: "Normal" },
  { value: "fast", label: "Fast" },
];

const TRAY_CLICK_OPTIONS: Array<{ value: TrayClickAction; label: string }> = [
  { value: "menu", label: "Open menu" },
  { value: "capture", label: "Capture" },
  { value: "studio", label: "Open Studio" },
];

const UPDATE_MODE_OPTIONS: Array<{ value: AutoUpdateMode; label: string }> = [
  { value: "auto_download", label: "Auto-download" },
  { value: "notify", label: "Notify only" },
  { value: "manual", label: "Manual" },
];

const SNAP_AFTER_OPTIONS: Array<{ value: SnapAfterCapture; label: string }> = [
  { value: "studio", label: "Open in Studio" },
  { value: "quick_copy", label: "Quick Copy" },
];

const UPDATE_NOTE_KIND_LABELS: Record<ChangeKind, string> = {
  new: "New",
  improved: "Improved",
  fixed: "Fixed",
};

export function SettingsModal({
  open,
  settings,
  resolvedDefaultDir,
  appVersion,
  updateStatus,
  updateInfo,
  updateError,
  updateProgress,
  lastUpdateCheckAt = null,
  hasUnsavedEdits = false,
  confirmRestartUpdate = false,
  saving = false,
  saveError = null,
  initialSection = "general",
  onClose,
  onSave,
  onOpenFolder,
  onCheckUpdates,
  onInstallUpdate,
  onCancelRestartConfirm,
  onConfirmRestartUpdate,
  onOpenReleases,
  onOpenChangelog,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [recordingTarget, setRecordingTarget] = useState<"scroll" | "snap" | "ocr" | null>(null);
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const updatesRef = useRef<HTMLDivElement>(null);
  const speedSegRef = useRef<HTMLDivElement>(null);
  const snapAfterSegRef = useRef<HTMLDivElement>(null);
  const traySegRef = useRef<HTMLDivElement>(null);
  const updateModeSegRef = useRef<HTMLDivElement>(null);
  const modalMount = useAnimatedMount(open, 150);
  const speedPill = useSlidingIndicator(speedSegRef, draft.auto_scroll_speed, modalMount.mounted);
  const snapAfterPill = useSlidingIndicator(
    snapAfterSegRef,
    draft.snap_after_capture,
    modalMount.mounted,
  );
  const trayPill = useSlidingIndicator(traySegRef, draft.tray_click_action, modalMount.mounted);
  const updateModePill = useSlidingIndicator(
    updateModeSegRef,
    draft.auto_update_mode,
    modalMount.mounted,
  );

  useModalFocusTrap(open, dialogRef);

  useEffect(() => {
    if (open) {
      setDraft(settings);
      setRecordingTarget(null);
      setHotkeyError(null);
    }
  }, [open, settings]);

  useEffect(() => {
    if (open && initialSection === "updates" && updatesRef.current) {
      updatesRef.current.scrollIntoView({ block: "nearest" });
    }
  }, [open, initialSection]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (recordingTarget) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") {
          setRecordingTarget(null);
          setHotkeyError(null);
          return;
        }
        const parsed = formatHotkeyFromEvent(e);
        if (!parsed) {
          return;
        }
        if (!parsed.ok) {
          setHotkeyError(parsed.error);
          return;
        }
        const normalizedSpec = parsed.spec.toLowerCase();
        if (normalizedSpec === "shift+win+s") {
          setHotkeyError("Use the Replace Win+Shift+S switch below instead.");
          return;
        }
        if (draft.replace_print_screen && normalizedSpec === "printscreen") {
          setHotkeyError("PrintScreen is already handled by the Replace PrintScreen switch.");
          return;
        }
        const otherKeys = [
          recordingTarget !== "scroll" ? draft.capture_hotkey : "",
          recordingTarget !== "snap" ? draft.capture_hotkey_alt : "",
          recordingTarget !== "ocr" ? draft.ocr_hotkey : "",
        ]
          .map((k) => k.trim().toLowerCase())
          .filter(Boolean);
        if (otherKeys.includes(normalizedSpec)) {
          setHotkeyError("Scroll, Snap, and Quick OCR hotkeys must differ.");
          return;
        }
        if (recordingTarget === "scroll") {
          setDraft((prev) => ({ ...prev, capture_hotkey: parsed.spec }));
        } else if (recordingTarget === "snap") {
          setDraft((prev) => ({ ...prev, capture_hotkey_alt: parsed.spec }));
        } else {
          setDraft((prev) => ({ ...prev, ocr_hotkey: parsed.spec }));
        }
        setRecordingTarget(null);
        setHotkeyError(null);
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [
    draft.capture_hotkey,
    draft.capture_hotkey_alt,
    draft.ocr_hotkey,
    draft.replace_print_screen,
    onClose,
    open,
    recordingTarget,
  ]);

  if (!modalMount.mounted) return null;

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

  const displayHotkeyError = hotkeyError ?? saveError;
  const isUpdateBusy =
    updateStatus === "checking" ||
    updateStatus === "downloading" ||
    updateStatus === "installing";

  return (
    <div
      className="modal-backdrop"
      data-state={modalMount.state}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="settings-modal"
        data-state={modalMount.state}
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
            <div
              ref={speedSegRef}
              className="shape-seg"
              data-pill-ready={speedPill.ready ? "true" : undefined}
              role="radiogroup"
              aria-label="Auto-scroll speed"
            >
              {speedPill.ready && speedPill.style && (
                <span
                  className={`sliding-pill ${speedPill.animated ? "is-animated" : ""}`}
                  style={speedPill.style}
                  aria-hidden="true"
                />
              )}
              {SPEED_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  data-pill-key={opt.value}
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
              <div className="setting-label">After Snap capture</div>
              <div className="setting-desc">Open Studio editor or copy with a mini toast</div>
            </div>
            <div
              ref={snapAfterSegRef}
              className="shape-seg"
              data-pill-ready={snapAfterPill.ready ? "true" : undefined}
              role="radiogroup"
              aria-label="After Snap capture"
            >
              {snapAfterPill.ready && snapAfterPill.style && (
                <span
                  className={`sliding-pill ${snapAfterPill.animated ? "is-animated" : ""}`}
                  style={snapAfterPill.style}
                  aria-hidden="true"
                />
              )}
              {SNAP_AFTER_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  data-pill-key={opt.value}
                  aria-checked={draft.snap_after_capture === opt.value}
                  className={draft.snap_after_capture === opt.value ? "on" : ""}
                  style={{ width: "auto", padding: "0 9px", whiteSpace: "nowrap" }}
                  onClick={() => setDraft((prev) => ({ ...prev, snap_after_capture: opt.value }))}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="setting-row">
            <div>
              <div className="setting-label">Tray icon left-click</div>
              <div className="setting-desc">Action when clicking the system tray icon</div>
            </div>
            <div
              ref={traySegRef}
              className="shape-seg"
              data-pill-ready={trayPill.ready ? "true" : undefined}
              role="radiogroup"
              aria-label="Tray icon left-click"
            >
              {trayPill.ready && trayPill.style && (
                <span
                  className={`sliding-pill ${trayPill.animated ? "is-animated" : ""}`}
                  style={trayPill.style}
                  aria-hidden="true"
                />
              )}
              {TRAY_CLICK_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  data-pill-key={opt.value}
                  aria-checked={draft.tray_click_action === opt.value}
                  className={draft.tray_click_action === opt.value ? "on" : ""}
                  style={{ width: "auto", padding: "0 9px", whiteSpace: "nowrap" }}
                  onClick={() => setDraft((prev) => ({ ...prev, tray_click_action: opt.value }))}
                >
                  {opt.label}
                </button>
              ))}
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
            <div className="setting-row">
              <div className="setting-label">Capture hotkeys</div>
              <button
                type="button"
                className="opt-btn sm"
                disabled={saving}
                onClick={() => {
                  setRecordingTarget(null);
                  setHotkeyError(null);
                  setDraft((prev) => ({
                    ...prev,
                    capture_hotkey: "F9",
                    capture_hotkey_alt: "F8",
                    ocr_hotkey: "Ctrl+Alt+O",
                  }));
                }}
              >
                Reset hotkeys
              </button>
            </div>
            <div className="shortcut-grid">
              <div className="shortcut-item">
                <span>Scroll capture</span>
                <span className="flex items-center gap-1.5">
                  <kbd className="kbd">{draft.capture_hotkey}</kbd>
                  <button
                    type="button"
                    aria-label="Change scroll capture hotkey"
                    className={`opt-btn sm ${recordingTarget === "scroll" ? "pri" : ""}`}
                    onClick={() => {
                      setHotkeyError(null);
                      setRecordingTarget((cur) => (cur === "scroll" ? null : "scroll"));
                    }}
                  >
                    {recordingTarget === "scroll" ? "Press shortcut..." : "Change"}
                  </button>
                </span>
              </div>

              <div className="shortcut-item">
                <span>Snap capture</span>
                <span className="flex items-center gap-1.5">
                  <kbd className="kbd">{draft.capture_hotkey_alt || "Disabled"}</kbd>
                  <button
                    type="button"
                    aria-label="Change snap capture hotkey"
                    className={`opt-btn sm ${recordingTarget === "snap" ? "pri" : ""}`}
                    onClick={() => {
                      setHotkeyError(null);
                      setRecordingTarget((cur) => (cur === "snap" ? null : "snap"));
                    }}
                  >
                    {recordingTarget === "snap" ? "Press shortcut..." : "Change"}
                  </button>
                  <button
                    type="button"
                    className="opt-btn sm"
                    aria-label="Clear snap capture hotkey"
                    disabled={!draft.capture_hotkey_alt}
                    onClick={() => {
                      setRecordingTarget(null);
                      setHotkeyError(null);
                      setDraft((prev) => ({ ...prev, capture_hotkey_alt: "" }));
                    }}
                  >
                    Clear
                  </button>
                </span>
              </div>

              <div className="shortcut-item">
                <span>Quick OCR</span>
                <span className="flex items-center gap-1.5">
                  <kbd className="kbd">{draft.ocr_hotkey || "Disabled"}</kbd>
                  <button
                    type="button"
                    aria-label="Change quick OCR hotkey"
                    className={`opt-btn sm ${recordingTarget === "ocr" ? "pri" : ""}`}
                    onClick={() => {
                      setHotkeyError(null);
                      setRecordingTarget((cur) => (cur === "ocr" ? null : "ocr"));
                    }}
                  >
                    {recordingTarget === "ocr" ? "Press shortcut..." : "Change"}
                  </button>
                  <button
                    type="button"
                    className="opt-btn sm"
                    aria-label="Clear quick OCR hotkey"
                    disabled={!draft.ocr_hotkey}
                    onClick={() => {
                      setRecordingTarget(null);
                      setHotkeyError(null);
                      setDraft((prev) => ({ ...prev, ocr_hotkey: "" }));
                    }}
                  >
                    Clear
                  </button>
                </span>
              </div>

              <div className="shortcut-item">
                <span>Auto scroll on/off</span>
                <kbd className="kbd">Alt+A</kbd>
              </div>
              <div className="shortcut-item">
                <span>Add frame manually</span>
                <kbd className="kbd">Alt+S</kbd>
              </div>
              <div className="shortcut-item">
                <span>Flip scroll direction</span>
                <kbd className="kbd">Alt+D</kbd>
              </div>
              <div className="shortcut-item">
                <span>Finish &amp; stitch</span>
                <kbd className="kbd">F10</kbd>
              </div>
              <div className="shortcut-item">
                <span>Cancel active capture</span>
                <kbd className="kbd">Esc x2</kbd>
              </div>
              <div className="shortcut-item">
                <span>Copy PNG path</span>
                <kbd className="kbd">Ctrl+Shift+C</kbd>
              </div>
            </div>

            <div className="setting-row" style={{ marginTop: 4 }}>
              <div>
                <div className="setting-label">Replace Win + Shift + S</div>
                <div className="setting-desc">
                  Open Snap capture instead of Windows Snipping Tool (normal windows)
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.replace_win_shift_s}
                aria-label="Replace Win+Shift+S"
                className={`switch-btn ${draft.replace_win_shift_s ? "on" : ""}`}
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    replace_win_shift_s: !prev.replace_win_shift_s,
                  }))
                }
              >
                <span className="switch-knob" />
              </button>
            </div>

            <div className="setting-row">
              <div>
                <div className="setting-label">Replace PrintScreen key</div>
                <div className="setting-desc">
                  Open Snap capture when pressing PrintScreen without modifiers
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.replace_print_screen}
                aria-label="Replace PrintScreen key"
                className={`switch-btn ${draft.replace_print_screen ? "on" : ""}`}
                onClick={() => {
                  setHotkeyError(null);
                  setDraft((prev) => {
                    const nextVal = !prev.replace_print_screen;
                    return {
                      ...prev,
                      replace_print_screen: nextVal,
                      capture_hotkey_alt:
                        nextVal && prev.capture_hotkey_alt.toLowerCase() === "printscreen"
                          ? ""
                          : prev.capture_hotkey_alt,
                      ocr_hotkey:
                        nextVal && prev.ocr_hotkey.toLowerCase() === "printscreen"
                          ? ""
                          : prev.ocr_hotkey,
                    };
                  });
                }}
              >
                <span className="switch-knob" />
              </button>
            </div>

            {displayHotkeyError && (
              <div className="setting-error" role="alert">
                {displayHotkeyError}
              </div>
            )}
          </div>

          <div className="setting-group" ref={updatesRef}>
            <div className="setting-row">
              <div>
                <div className="setting-label">Automatic updates</div>
                <div className="setting-desc">
                  Check and stage signed updates automatically
                </div>
              </div>
              <div
                ref={updateModeSegRef}
                className="shape-seg"
                data-pill-ready={updateModePill.ready ? "true" : undefined}
                role="radiogroup"
                aria-label="Automatic updates"
              >
                {updateModePill.ready && updateModePill.style && (
                  <span
                    className={`sliding-pill ${updateModePill.animated ? "is-animated" : ""}`}
                    style={updateModePill.style}
                    aria-hidden="true"
                  />
                )}
                {UPDATE_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    data-pill-key={opt.value}
                    aria-checked={draft.auto_update_mode === opt.value}
                    className={draft.auto_update_mode === opt.value ? "on" : ""}
                    style={{ width: "auto", padding: "0 9px", whiteSpace: "nowrap" }}
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        auto_update_mode: opt.value,
                        check_updates_on_startup: opt.value !== "manual",
                      }))
                    }
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="update-box">
              <div className="update-row">
                <div className="min-w-0 flex-1">
                  <div className="update-version-row">
                    <div className="setting-label mono">ScrollForge v{appVersion}</div>
                    <button
                      type="button"
                      className="version-notes-btn"
                      onClick={onOpenChangelog}
                    >
                      What's New
                    </button>
                    {lastUpdateCheckAt !== null && (
                      <span className="update-meta-checked">
                        Last checked {formatRelativeTime(lastUpdateCheckAt)}
                      </span>
                    )}
                  </div>
                  <div className="setting-desc">
                    {updateStatus === "checking" && "Checking GitHub Releases..."}
                    {updateStatus === "up-to-date" && "You are running the latest version."}
                    {updateStatus === "available" &&
                      updateInfo &&
                      `Update v${updateInfo.version} is available to download.`}
                    {updateStatus === "downloading" &&
                      `Downloading update${updateProgress !== null ? `: ${updateProgress}%` : "..."}`}
                    {updateStatus === "ready" &&
                      updateInfo &&
                      `Update v${updateInfo.version} downloaded and ready to install.`}
                    {updateStatus === "installing" && "Launching installer..."}
                    {updateStatus === "error" && (updateError || "Could not check for updates.")}
                    {updateStatus === "idle" &&
                      "Install signed updates directly from GitHub Releases."}
                  </div>
                </div>
                <div className="flex flex-none items-center gap-1.5">
                  <button
                    type="button"
                    className="opt-btn sm"
                    disabled={isUpdateBusy}
                    onClick={onCheckUpdates}
                  >
                    {updateStatus === "checking" && (
                      <span className="btn-spinner" aria-hidden="true" />
                    )}
                    <span>{updateStatus === "checking" ? "Checking..." : "Check for updates"}</span>
                  </button>
                  {(updateStatus === "available" || updateStatus === "ready") && (
                    <button
                      type="button"
                      className="opt-btn sm pri"
                      onClick={onInstallUpdate}
                    >
                      <Icon name="download" size={13} />
                      <span>
                        {updateStatus === "ready" ? "Restart & install" : "Download & install"}
                      </span>
                    </button>
                  )}
                  {updateStatus === "error" && (
                    <button
                      type="button"
                      className="opt-btn sm"
                      onClick={onOpenReleases}
                    >
                      Open Releases
                    </button>
                  )}
                </div>
              </div>

              {confirmRestartUpdate && hasUnsavedEdits && (
                <div className="update-unsaved-guard" role="alert">
                  <span>
                    You have unsaved annotations on the canvas. Restarting now will discard them.
                  </span>
                  <div className="flex flex-none items-center gap-1.5">
                    <button
                      type="button"
                      className="opt-btn sm"
                      onClick={onCancelRestartConfirm}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="opt-btn sm pri"
                      onClick={onConfirmRestartUpdate}
                    >
                      Restart anyway
                    </button>
                  </div>
                </div>
              )}

              {updateStatus === "downloading" && (
                <div className="update-progress" aria-label="Download progress">
                  <div
                    className="update-progress-fill"
                    style={{ width: `${updateProgress ?? 25}%` }}
                  />
                </div>
              )}

              {(updateStatus === "available" ||
                updateStatus === "downloading" ||
                updateStatus === "ready") &&
                updateInfo?.body &&
                (() => {
                  const parsedLines = parseUpdateNotesLines(updateInfo.body);
                  if (parsedLines.length === 0) return null;
                  return (
                    <div className="update-notes">
                      <div className="update-notes-head">
                        What's new in v{updateInfo.version}
                      </div>
                      <div className="update-notes-list">
                        {parsedLines.map((entry, idx) => (
                          <div
                            key={`${idx}-${entry.text.slice(0, 24)}`}
                            className="update-notes-row"
                          >
                            {entry.kind !== "note" && (
                              <span className={`changelog-badge is-${entry.kind}`}>
                                {UPDATE_NOTE_KIND_LABELS[entry.kind]}
                              </span>
                            )}
                            <span className="update-notes-text">{entry.text}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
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
