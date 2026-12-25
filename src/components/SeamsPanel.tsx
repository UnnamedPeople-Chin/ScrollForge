import { Icon } from "../lib/icons";
import { useAnimatedMount } from "../lib/motion";
import type { SeamGap, SessionFramesMeta } from "../types/studio";

interface SeamsPanelProps {
  open: boolean;
  seamYs: number[];
  seamFrames: number[];
  gaps: SeamGap[];
  meta: SessionFramesMeta;
  busy?: boolean;
  onJumpToSeam: (y: number) => void;
  onNudgeSeam: (frameIndex: number, delta: number) => void;
  onDropFrame: (frameIndex: number) => void;
  onResetAll: () => void;
  onClose: () => void;
}

export function SeamsPanel({
  open,
  seamYs,
  seamFrames,
  gaps,
  meta,
  busy = false,
  onJumpToSeam,
  onNudgeSeam,
  onDropFrame,
  onResetAll,
  onClose,
}: SeamsPanelProps) {
  const panelMount = useAnimatedMount(open, 150);
  if (!panelMount.mounted) return null;
  const gapSet = new Set(gaps.map((g) => g.y_position));
  const hasSessionFrames = meta.total_frames > 0;
  const activeFrames = Math.max(0, meta.total_frames - meta.dropped_indices.length);
  const canDrop = hasSessionFrames && activeFrames > 1;
  const hasEdits =
    meta.dropped_indices.length > 0 ||
    Object.values(meta.overlap_nudges).some((val) => val !== 0);

  return (
    <aside
      className="seams-panel"
      data-state={panelMount.state}
      role="region"
      aria-label="Seam review and frame adjustments"
    >
      <div className="seams-head">
        <div className="flex items-center gap-1.5">
          <Icon name="seams" size={14} />
          <span className="font-semibold">Seams ({seamYs.length})</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="opt-btn sm"
            disabled={!hasEdits || busy}
            title="Reset manual nudges and dropped frames"
            onClick={onResetAll}
          >
            {busy ? (
              <span className="btn-spinner" aria-hidden="true" />
            ) : (
              <Icon name="reset" size={12} />
            )}
            <span>Reset</span>
          </button>
          <button
            type="button"
            className="toast-close"
            aria-label="Close seams panel"
            onClick={onClose}
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      </div>

      {!hasSessionFrames && (
        <div className="seams-note">
          Frame drop and seam nudges apply to captured sessions.
        </div>
      )}

      <div className="seams-list">
        {seamYs.map((sy, idx) => {
          const isGap = gapSet.has(sy);
          const frameKey = seamFrames[idx] ?? idx + 1;
          const nudge = meta.overlap_nudges[frameKey] ?? 0;
          return (
            <div key={`${idx}-${sy}`} className={`seam-row ${isGap ? "is-gap" : ""}`}>
              <button
                type="button"
                className="seam-jump"
                title="Scroll canvas to seam"
                onClick={() => onJumpToSeam(sy)}
              >
                <span className="font-medium">{isGap ? `Gap ${idx + 1}` : `Seam ${idx + 1}`}</span>
                <span className="mono text-[11px]" style={{ color: "var(--tx2)" }}>
                  {sy}px
                  {nudge !== 0 ? ` (${nudge > 0 ? `+${nudge}` : nudge})` : ""}
                </span>
              </button>

              <div className="seam-actions">
                <button
                  type="button"
                  className="opt-btn sm"
                  disabled={!hasSessionFrames || busy}
                  aria-label={`Decrease overlap for seam ${idx + 1}`}
                  title="Shift seam +4 px looser overlap"
                  onClick={() => onNudgeSeam(frameKey, -4)}
                >
                  -4
                </button>
                <button
                  type="button"
                  className="opt-btn sm"
                  disabled={!hasSessionFrames || busy}
                  aria-label={`Increase overlap for seam ${idx + 1}`}
                  title="Shift seam +4 px tighter overlap"
                  onClick={() => onNudgeSeam(frameKey, 4)}
                >
                  +4
                </button>
                <button
                  type="button"
                  className="opt-btn sm dg"
                  disabled={!canDrop || busy}
                  aria-label={`Drop frame at seam ${idx + 1}`}
                  title="Drop frame at this seam and restitch"
                  onClick={() => onDropFrame(frameKey)}
                >
                  <Icon name="trash" size={12} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
