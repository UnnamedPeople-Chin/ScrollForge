import { useEffect, useRef, useState } from "react";
import {
  CHANGELOG_RELEASES,
  getChangesSince,
  normalizeVersion,
  type ChangeKind,
  type ChangelogRelease,
} from "../lib/changelog";
import { BrandMark, Icon } from "../lib/icons";
import { useAnimatedMount, useModalFocusTrap } from "../lib/motion";

interface WhatsNewModalProps {
  open: boolean;
  mode: "post-update" | "history";
  currentVersion: string;
  fromVersion: string | null;
  onClose: () => void;
  onOpenReleases: () => void;
}

const KIND_LABELS: Record<ChangeKind, string> = {
  new: "New",
  improved: "Improved",
  fixed: "Fixed",
};

function ReleaseCard({
  release,
  highlight = false,
}: {
  release: ChangelogRelease;
  highlight?: boolean;
}) {
  return (
    <section
      className={`changelog-card ${highlight ? "is-current" : ""}`}
      aria-label={`Version ${release.version}`}
    >
      <div className="changelog-card-head">
        <div className="changelog-card-meta">
          <span className="changelog-ver-pill mono">v{release.version}</span>
          <h3 className="changelog-card-title">{release.title}</h3>
        </div>
        <span className="changelog-date mono">{release.date}</span>
      </div>
      {release.summary && <p className="changelog-summary">{release.summary}</p>}
      <ul className="changelog-list">
        {release.changes.map((item, idx) => (
          <li key={`${release.version}-${idx}`} className="changelog-item">
            <span className={`changelog-badge is-${item.kind}`}>
              {KIND_LABELS[item.kind]}
            </span>
            <span className="changelog-item-text">{item.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WhatsNewModal({
  open,
  mode,
  currentVersion,
  fromVersion,
  onClose,
  onOpenReleases,
}: WhatsNewModalProps) {
  const [showEarlier, setShowEarlier] = useState<boolean>(mode === "history");
  const dialogRef = useRef<HTMLDivElement>(null);
  const modalMount = useAnimatedMount(open, 150);
  const earlierMount = useAnimatedMount(showEarlier, 220);

  useModalFocusTrap(open, dialogRef);

  useEffect(() => {
    if (open) {
      setShowEarlier(mode === "history");
    }
  }, [open, mode]);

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

  if (!modalMount.mounted) return null;

  const normCurrent = normalizeVersion(currentVersion);
  const normFrom = fromVersion ? normalizeVersion(fromVersion) : null;
  const highlighted = getChangesSince(
    normCurrent,
    mode === "post-update" ? normFrom : null,
  );
  const highlightedVersions = new Set(highlighted.map((r) => r.version));
  const earlierReleases = CHANGELOG_RELEASES.filter(
    (r) => !highlightedVersions.has(r.version),
  );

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
        className="settings-modal whats-new-modal"
        data-state={modalMount.state}
        role="dialog"
        aria-modal="true"
        aria-labelledby="whats-new-title"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <BrandMark size={20} />
            <h2 id="whats-new-title" className="modal-title">
              {mode === "post-update" ? "What's New" : "Changelog"}
            </h2>
            <span className="whats-new-ver-chip mono">v{normCurrent}</span>
            {mode === "post-update" && normFrom && (
              <span className="whats-new-from mono">
                Updated from v{normFrom}
              </span>
            )}
          </div>
          <button
            type="button"
            className="toast-close"
            aria-label="Close changelog"
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="modal-body whats-new-body">
          {highlighted.map((release, idx) => (
            <ReleaseCard
              key={release.version}
              release={release}
              highlight={idx === 0}
            />
          ))}

          {earlierReleases.length > 0 && (
            <div className="changelog-earlier-wrap">
              <button
                type="button"
                className={`changelog-earlier-toggle ${showEarlier ? "open" : ""}`}
                aria-expanded={showEarlier}
                onClick={() => setShowEarlier((prev) => !prev)}
              >
                <Icon name="chev" size={14} className="chev-icon" />
                <span>
                  {showEarlier
                    ? "Hide earlier releases"
                    : `Show earlier releases (${earlierReleases.length})`}
                </span>
              </button>

              {earlierMount.mounted && (
                <div className="collapsible-wrap" data-state={earlierMount.state}>
                  <div className="collapsible-inner">
                    <div className="changelog-earlier-list">
                      {earlierReleases.map((release) => (
                        <ReleaseCard key={release.version} release={release} />
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="modal-foot whats-new-foot">
          <button type="button" className="opt-btn" onClick={onOpenReleases}>
            <span>All releases on GitHub</span>
          </button>
          <button type="button" className="opt-btn pri" onClick={onClose}>
            <span>{mode === "post-update" ? "Got it" : "Close"}</span>
            <kbd className="kbd" aria-hidden="true">
              Esc
            </kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
