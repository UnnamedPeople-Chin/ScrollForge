export type ThemeMode = "dark" | "light";

export type ToolId =
  | "select"
  | "pan"
  | "crop"
  | "ocr"
  | "blur"
  | "highlight"
  | "text"
  | "pen"
  | "eraser"
  | "shapes";

export type ShapeKind = "Rectangle" | "Ellipse" | "Arrow" | "Line";
export type PdfMode = "continuous" | "paginated";
export type QuickExportFormat = "png" | "pdf_paginated" | "pdf_continuous";
export type QuickCopyMode = "path" | "file";
export type AiSlicesCopyMode = "paths" | "files";

export interface QuickExportResult {
  path: string;
  filename: string;
  copy_mode: QuickCopyMode;
}

export interface AiSlicesResult {
  dir: string;
  paths: string[];
  count: number;
  copy_mode: AiSlicesCopyMode;
}

export type TrayMenuDirection = "up" | "down" | "left" | "right";
export type TrayAction =
  | "capture"
  | "capture_scroll"
  | "capture_snap"
  | "capture_ocr"
  | "open_studio"
  | "open_settings"
  | "open_export_folder"
  | "install_update"
  | "quit";

export interface TrayMenuStatePayload {
  seq: number;
  direction: TrayMenuDirection;
  theme: ThemeMode;
  capture_hotkey: string;
  capture_hotkey_alt: string;
  ocr_hotkey: string;
  replace_win_shift_s: boolean;
  replace_print_screen: boolean;
  version: string;
  update_version?: string | null;
  update_ready?: boolean;
}

export type QuickToastKind = "snap" | "ocr" | "ocr_empty" | "error";
export type QuickToastAction =
  | "edit"
  | "pin"
  | "ocr"
  | "save"
  | "open_folder"
  | "copy_text"
  | "copy_image";

export interface QuickToastPayload {
  seq: number;
  kind: QuickToastKind;
  title: string;
  subtitle: string;
  theme: ThemeMode;
  thumb_base64: string | null;
  width: number;
  height: number;
  filename: string;
  ocr_text: string | null;
  ocr_lines: number;
  ocr_chars: number;
  ocr_language: string | null;
  saved_path: string | null;
  has_capture: boolean;
}

export interface SeamGap {
  frame_index: number;
  y_position: number;
  confidence: number;
}

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StrokeAnnotation {
  id: string;
  type: "stroke";
  kind: "pen" | "highlight";
  points: Array<{ x: number; y: number }>;
  color: string;
  width: number;
}

export interface ShapeAnnotation {
  id: string;
  type: "shape";
  kind: ShapeKind;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  width: number;
}

export interface TextAnnotation {
  id: string;
  type: "text";
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

export type BlurStyle = "Pixelate" | "Smooth" | "Frosted" | "Solid";

export interface BlurLook {
  style: BlurStyle;
  round: boolean;
  /** Cover colour, used by the Solid style only. */
  color: string;
}

export interface BlurAnnotation extends BlurLook {
  id: string;
  type: "blur";
  x: number;
  y: number;
  w: number;
  h: number;
  blockSize: number;
}

export type AnnotationItem =
  | StrokeAnnotation
  | ShapeAnnotation
  | TextAnnotation
  | BlurAnnotation;

export interface DocumentSnapshot {
  annotations: AnnotationItem[];
  cropRect: CropRect | null;
}

export interface DocumentState {
  width: number;
  height: number;
  filename: string;
  usedFrames: number;
  seamYs: number[];
  /** Captured frame index that starts at each seam, in the same order as `seamYs`. */
  seamFrames: number[];
  gaps: SeamGap[];
  annotations: AnnotationItem[];
  cropRect: CropRect | null;
  undoStack: DocumentSnapshot[];
  redoStack: DocumentSnapshot[];
}

export type AutoScrollSpeed = "slow" | "normal" | "fast";
export type TrayClickAction = "menu" | "capture" | "studio";
export type AutoUpdateMode = "auto_download" | "notify" | "manual";
export type SnapAfterCapture = "studio" | "quick_copy";

export interface AppSettings {
  theme: ThemeMode;
  default_export_dir: string | null;
  stitch_min_confidence: number;
  auto_scroll_speed: AutoScrollSpeed;
  tray_click_action: TrayClickAction;
  launch_on_startup: boolean;
  capture_hotkey: string;
  capture_hotkey_alt: string;
  ocr_hotkey: string;
  replace_win_shift_s: boolean;
  replace_print_screen: boolean;
  snap_after_capture: SnapAfterCapture;
  check_updates_on_startup: boolean;
  auto_update_mode: AutoUpdateMode;
}

export interface OcrExtractResult {
  text: string;
  lines: number;
  chars: number;
  language: string;
}

export type RecentCaptureSource = "capture" | "saved" | "opened";

export interface RecentCaptureEntry {
  id: string;
  path: string;
  filename: string;
  width: number;
  height: number;
  used_frames: number;
  timestamp_ms: number;
  source: RecentCaptureSource;
  managed_cache: boolean;
  thumb_base64: string;
}

export interface UpdateInfo {
  version: string;
  body: string | null;
  date: string | null;
}

export type UpdateStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error";

export interface SessionFramesMeta {
  total_frames: number;
  dropped_indices: number[];
  overlap_nudges: Record<number, number>;
}

export interface CaptureCompletedPayload {
  id?: string;
  image_base64: string;
  width: number;
  height: number;
  used_frames: number;
  seam_ys: number[];
  seam_frames: number[];
  gaps: SeamGap[];
  filename: string;
  reached_limit?: boolean;
}

export type ManualSnapResult = "added" | "unchanged";

export interface CaptureProgressPayload {
  frames: number;
  width: number;
  height: number;
  auto_scroll: boolean;
  scroll_up?: boolean;
  reached_bottom: boolean;
  reached_limit?: boolean;
  last_snap_result?: ManualSnapResult | null;
  snap_seq?: number;
}

export interface VirtualBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LogicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type CaptureTargetMode = "region" | "window" | "fullscreen";
export type CaptureActionMode = "scroll" | "snap" | "ocr";

export interface CaptureWindowInfo {
  hwnd: number;
  title: string;
  rect: LogicalRect;
}

export interface CaptureMonitorInfo {
  index: number;
  name: string;
  is_primary: boolean;
  rect: LogicalRect;
  scale_factor: number;
}

export interface SelectionPayload {
  rel_x: number;
  rel_y: number;
  rel_w: number;
  rel_h: number;
  logical_x: number;
  logical_y: number;
  logical_w: number;
  logical_h: number;
  phys_rect?: LogicalRect | null;
  target_hwnd?: number | null;
}

export interface SelectorBackdropPayload {
  image_base64: string;
  bounds: VirtualBounds;
  windows: CaptureWindowInfo[];
  monitors: CaptureMonitorInfo[];
  last_region?: LogicalRect | null;
  initial_action?: CaptureActionMode | null;
}

export interface CountdownTickPayload {
  remaining: number;
}

export interface ImagePayload {
  image_base64: string;
  width: number;
  height: number;
  filename: string;
}
