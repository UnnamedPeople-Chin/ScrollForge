import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureLabel } from "../components/EmptyState";
import { BrandMark } from "../lib/icons";
import App from "../App";
import { CaptureCountdownView, CaptureHudView, RegionSelectorView } from "../components/OverlayViews";
import { QuickToastView } from "../components/QuickToastView";
import { ToastStack } from "../components/Toast";
import { TrayMenuView } from "../components/TrayMenuView";
import { LAST_SEEN_VERSION_KEY } from "../lib/changelog";
import * as tauriApi from "../lib/tauriApi";

describe("ScrollForge Studio App", () => {
  beforeEach(() => {
    localStorage.clear();
  });
  it("renders empty state with disabled editor/export buttons and toggles theme", () => {
    render(<App />);

    expect(screen.getByText("Capture the whole page, not just the screen")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Select/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Save All/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Pin to screen/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Capture$/i })).toBeEnabled();

    const lightBtn = screen.getByRole("button", { name: "Light" });
    fireEvent.click(lightBtn);
    expect(document.documentElement.dataset.theme).toBe("light");

    const darkBtn = screen.getByRole("button", { name: "Dark" });
    fireEvent.click(darkBtn);
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("opens and saves settings modal with keyboard Escape close", async () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();

    const fastBtn = screen.getByRole("radio", { name: "Fast" });
    fireEvent.click(fastBtn);
    expect(fastBtn).toHaveAttribute("aria-checked", "true");

    // After Snap capture option: Open in Studio vs Quick Copy.
    const quickCopyRadio = screen.getByRole("radio", { name: "Quick Copy" });
    fireEvent.click(quickCopyRadio);
    expect(quickCopyRadio).toHaveAttribute("aria-checked", "true");

    const openMenuTrayBtn = screen.getByRole("radio", { name: "Open menu" });
    const captureTrayBtn = screen.getByRole("radio", { name: "Capture" });
    const openStudioTrayBtn = screen.getByRole("radio", { name: "Open Studio" });
    expect(openMenuTrayBtn).toHaveAttribute("aria-checked", "true");
    fireEvent.click(captureTrayBtn);
    expect(captureTrayBtn).toHaveAttribute("aria-checked", "true");
    fireEvent.click(openStudioTrayBtn);
    expect(openStudioTrayBtn).toHaveAttribute("aria-checked", "true");

    const startupSwitch = screen.getByRole("switch", { name: "Launch on Windows startup" });
    fireEvent.click(startupSwitch);
    expect(startupSwitch).toHaveAttribute("aria-checked", "true");

    // Hotkey rebinding in Settings: record Ctrl+Shift+X, reject Win+Shift+S with switch hint, reset to defaults.
    const changeScrollBtn = screen.getByRole("button", { name: "Change scroll capture hotkey" });
    fireEvent.click(changeScrollBtn);
    expect(screen.getByText("Press shortcut...")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();

    fireEvent.click(changeScrollBtn);
    fireEvent.keyDown(window, { key: "s", code: "KeyS", metaKey: true, shiftKey: true });
    expect(screen.getByText(/Replace Win\+Shift\+S switch/i)).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "x", code: "KeyX", ctrlKey: true, shiftKey: true });
    expect(screen.getByText("Ctrl+Shift+X")).toBeInTheDocument();

    const winShiftSSwitch = screen.getByRole("switch", { name: "Replace Win+Shift+S" });
    fireEvent.click(winShiftSSwitch);
    expect(winShiftSSwitch).toHaveAttribute("aria-checked", "true");

    const prtScSwitch = screen.getByRole("switch", { name: "Replace PrintScreen key" });
    fireEvent.click(prtScSwitch);
    expect(prtScSwitch).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("button", { name: "Reset hotkeys" }));
    expect(screen.getAllByText("F9").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("F8")).toBeInTheDocument();
    expect(screen.getByText("Ctrl+Alt+O")).toBeInTheDocument();

    // Updates section controls
    const autoDownloadBtn = screen.getByRole("radio", { name: "Auto-download" });
    const notifyOnlyBtn = screen.getByRole("radio", { name: "Notify only" });
    const manualUpdateBtn = screen.getByRole("radio", { name: "Manual" });
    expect(autoDownloadBtn).toHaveAttribute("aria-checked", "true");
    fireEvent.click(notifyOnlyBtn);
    expect(notifyOnlyBtn).toHaveAttribute("aria-checked", "true");
    fireEvent.click(manualUpdateBtn);
    expect(manualUpdateBtn).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(
      await screen.findByText(/Automatic updates require the installed ScrollForge desktop app/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Settings saved")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Recent menu opens & closes with Escape
    fireEvent.click(screen.getByRole("button", { name: "Recent" }));
    expect(screen.getByRole("menu", { name: "Recent captures" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("switches to loaded state via file upload and exercises tools, menus, seams, and zoom", async () => {
    const OriginalImage = window.Image;
    class MockImage {
      naturalWidth = 720;
      naturalHeight = 1100;
      onload: (() => void) | null = null;
      set src(_val: string) {
        setTimeout(() => this.onload?.(), 0);
      }
    }
    window.Image = MockImage as unknown as typeof Image;

    const OriginalFileReader = window.FileReader;
    class MockFileReader {
      result: string | ArrayBuffer | null = null;
      onload: (() => void) | null = null;
      readAsDataURL() {
        this.result = "data:image/png;base64,AAAA";
        setTimeout(() => this.onload?.(), 0);
      }
    }
    window.FileReader = MockFileReader as unknown as typeof FileReader;

    try {
      const { container } = render(<App />);
      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
      const file = new File([new Uint8Array([1, 2, 3])], "demo_scroll.png", { type: "image/png" });
      fireEvent.change(fileInput, { target: { files: [file] } });

      expect(await screen.findByText("demo_scroll.png")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Recapture/i })).toBeEnabled();
      expect(screen.getByRole("button", { name: /Blur/i })).toBeEnabled();
      expect(screen.getByRole("button", { name: /Pin to screen/i })).toBeEnabled();

      // Switch tools and open Shapes dropdown
      fireEvent.click(screen.getByRole("button", { name: /Blur/i }));
      expect(screen.getByText(/Drag over sensitive text/i)).toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "Pixelate" })).toBeChecked();
      expect(screen.queryByRole("radio", { name: "Carbon" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("radio", { name: "Solid" }));
      expect(screen.getByRole("radio", { name: "Carbon" })).toBeChecked();
      expect(screen.queryByRole("button", { name: "Increase Strength" })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /Shapes/i }));
      const arrowMenuItem = screen.getByRole("menuitemradio", { name: "Arrow" });
      fireEvent.click(arrowMenuItem);
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();

      // Open Export PDF dropdown and close via Escape
      fireEvent.click(screen.getByRole("button", { name: /Export PDF/i }));
      expect(screen.getByRole("menu", { name: "PDF export mode" })).toBeInTheDocument();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();

      // Open Copy split dropdown, verify all 6 options, and close via Escape
      fireEvent.click(screen.getByRole("button", { name: "More copy options" }));
      expect(screen.getByRole("menu", { name: "Copy options" })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: /Copy image/i })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: /Copy PNG path/i })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: /Copy PNG as file/i })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: /Copy Paginated PDF path/i })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: /Copy HD slices \(paths\)/i })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: /Copy HD slices \(files\)/i })).toBeInTheDocument();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();

      // Exercise Copy PNG path, Copy HD slices (files), and Ctrl+Shift+C gracefully outside Tauri
      const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,AAAA";
      try {
        fireEvent.click(screen.getByRole("button", { name: "More copy options" }));
        fireEvent.click(screen.getByRole("menuitem", { name: /Copy PNG path/i }));
        expect(await screen.findByText("Couldn't copy export")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "More copy options" }));
        fireEvent.click(screen.getByRole("menuitem", { name: /Copy HD slices \(files\)/i }));
        expect(await screen.findByText("Couldn't create HD slices")).toBeInTheDocument();

        fireEvent.keyDown(window, { key: "C", ctrlKey: true, shiftKey: true });
        expect(await screen.findByText("Couldn't copy export")).toBeInTheDocument();

        // Switch to OCR tool via keyboard O, open Extracted Text modal, close via Escape
        fireEvent.keyDown(window, { key: "o" });
        const extractFullBtn = screen.getByRole("button", { name: /Extract full image/i });
        expect(extractFullBtn).toBeEnabled();
        fireEvent.click(extractFullBtn);
        expect(await screen.findByRole("dialog", { name: "Extracted Text" })).toBeInTheDocument();
        expect(
          await screen.findByText(/Windows Native OCR requires the ScrollForge desktop app/i),
        ).toBeInTheDocument();
        fireEvent.keyDown(window, { key: "Escape" });
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      } finally {
        HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      }

      // Zoom controls
      fireEvent.click(screen.getByRole("button", { name: "100%" }));
      expect(screen.getAllByText("100%").length).toBe(2);
      fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
      expect(screen.getByText("125%")).toBeInTheDocument();
    } finally {
      window.Image = OriginalImage;
      window.FileReader = OriginalFileReader;
    }
  });

  it("ignores tool keyboard shortcuts while focus is in a textarea", async () => {
    const OriginalImage = window.Image;
    class MockImage {
      naturalWidth = 400;
      naturalHeight = 500;
      onload: (() => void) | null = null;
      set src(_val: string) {
        setTimeout(() => this.onload?.(), 0);
      }
    }
    window.Image = MockImage as unknown as typeof Image;

    const OriginalFileReader = window.FileReader;
    class MockFileReader {
      result: string | ArrayBuffer | null = null;
      onload: (() => void) | null = null;
      readAsDataURL() {
        this.result = "data:image/png;base64,AAAA";
        setTimeout(() => this.onload?.(), 0);
      }
    }
    window.FileReader = MockFileReader as unknown as typeof FileReader;

    try {
      const { container } = render(<App />);
      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
      const file = new File([new Uint8Array([1, 2, 3])], "keys.png", { type: "image/png" });
      fireEvent.change(fileInput, { target: { files: [file] } });
      expect(await screen.findByText("keys.png")).toBeInTheDocument();

      const ta = document.createElement("textarea");
      container.appendChild(ta);
      ta.focus();
      fireEvent.keyDown(ta, { key: "b" });
      expect(screen.queryByText(/Drag over sensitive text/i)).not.toBeInTheDocument();
    } finally {
      window.Image = OriginalImage;
      window.FileReader = OriginalFileReader;
    }
  });

  it("renders dual action buttons in ToastStack and invokes both callbacks", () => {
    const onCopyPath = vi.fn();
    const onShowFolder = vi.fn();
    const onDismiss = vi.fn();
    render(
      <ToastStack
        toasts={[
          {
            id: "t1",
            kind: "success",
            message: "Saved",
            subtitle: "capture.png",
            actions: [
              { label: "Copy path", onClick: onCopyPath },
              { label: "Show in folder", onClick: onShowFolder },
            ],
          },
        ]}
        onDismiss={onDismiss}
      />,
    );

    const copyBtn = screen.getByRole("button", { name: "Copy path" });
    const folderBtn = screen.getByRole("button", { name: "Show in folder" });
    expect(copyBtn).toBeInTheDocument();
    expect(folderBtn).toBeInTheDocument();

    expect(document.querySelector(".toast-progress")).toBeInTheDocument();

    fireEvent.click(copyBtn);
    expect(onCopyPath).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith("t1");
  });

  it("renders sticky ToastStack without auto-dismiss progress bar", () => {
    render(
      <ToastStack
        toasts={[
          {
            id: "sticky-1",
            kind: "success",
            sticky: true,
            message: "ScrollForge v0.5.7 ready to install",
            actions: [{ label: "Restart now", primary: true, onClick: vi.fn() }],
          },
        ]}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Restart now" })).toHaveClass("pri");
    expect(document.querySelector(".toast-progress")).not.toBeInTheDocument();
  });

  it("renders TrayMenuView update action row when a staged update is available", async () => {
    const spy = vi.spyOn(tauriApi, "getTrayMenuState").mockResolvedValueOnce({
      seq: 2,
      direction: "up",
      theme: "dark",
      capture_hotkey: "F9",
      capture_hotkey_alt: "F8",
      ocr_hotkey: "Ctrl+Alt+O",
      replace_win_shift_s: true,
      replace_print_screen: false,
      version: "0.5.13",
      update_version: "0.5.14",
      update_ready: true,
    });
    try {
      render(<TrayMenuView />);
      expect(
        await screen.findByRole("menuitem", { name: /Restart to update v0\.5\.14/i }),
      ).toBeInTheDocument();
      expect(screen.getByText("Win+Shift+S")).toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it("renders TrayMenuView with separate Scroll, Snap, OCR actions, keyboard navigation, and theme toggle", async () => {
    render(<TrayMenuView />);

    const menu = screen.getByRole("menu", { name: "ScrollForge tray menu" });
    expect(menu).toBeInTheDocument();
    const scrollItem = screen.getByRole("menuitem", { name: /Scroll Capture/i });
    const snapItem = screen.getByRole("menuitem", { name: /Snap Capture/i });
    const ocrItem = screen.getByRole("menuitem", { name: /Quick OCR/i });
    const studioItem = screen.getByRole("menuitem", { name: /Open Studio/i });
    const folderItem = screen.getByRole("menuitem", { name: /Open export folder/i });
    const settingsItem = screen.getByRole("menuitem", { name: /Settings/i });
    const quitItem = screen.getByRole("menuitem", { name: /Quit ScrollForge/i });
    expect(scrollItem).toBeInTheDocument();
    expect(snapItem).toBeInTheDocument();
    expect(ocrItem).toBeInTheDocument();
    expect(studioItem).toBeInTheDocument();
    expect(folderItem).toBeInTheDocument();
    expect(settingsItem).toBeInTheDocument();
    expect(quitItem).toBeInTheDocument();

    scrollItem.focus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(snapItem);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(ocrItem);
    fireEvent.keyDown(menu, { key: "End" });
    expect(document.activeElement).toBe(quitItem);

    const prevTheme = document.documentElement.dataset.theme;
    const themeBtn = screen.getByRole("button", { name: /Switch to (light|dark) theme/i });
    fireEvent.click(themeBtn);
    expect(document.documentElement.dataset.theme).not.toBe(prevTheme);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector(".tray-card")).toHaveAttribute("data-state", "closed");

    fireEvent.blur(window);
    fireEvent.focus(window);
    await waitFor(() => {
      expect(document.querySelector(".tray-card")).toHaveAttribute("data-state", "open");
    });

    expect(document.querySelector('.tray-logo svg[data-brand-mark="scrollforge"]')).toBeInTheDocument();
  });

  it("renders the BrandMark in the header, and two marks never share SVG gradient IDs", () => {
    render(
      <>
        <App />
        <BrandMark size={52} />
      </>,
    );
    expect(document.querySelector('.studio-logo svg[data-brand-mark="scrollforge"]')).toBeInTheDocument();
    expect(document.querySelectorAll('svg[data-brand-mark="scrollforge"]')).toHaveLength(2);

    const gradientIds = Array.from(document.querySelectorAll("defs linearGradient, defs radialGradient")).map(
      (el) => el.id,
    );
    expect(gradientIds.length).toBeGreaterThanOrEqual(10);
    expect(new Set(gradientIds).size).toBe(gradientIds.length);
  });

  it("names auto-saved captures by time so the history can be told apart", () => {
    expect(captureLabel("ScrollForge_capture_2026-12-24_10-22-59.png")).toMatch(/24.*10.22/);
    expect(captureLabel("ScrollForge_capture_2026-12-24_10-22-59.png")).not.toBe(
      captureLabel("ScrollForge_capture_2026-12-23_11-22-59.png"),
    );
    expect(captureLabel("invoice.png")).toBe("invoice.png");
  });

  it("opens Changelog history from Settings and closes with Escape", async () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "What's New" }));
    const changelogDialog = await screen.findByRole("dialog", { name: "Changelog" });
    expect(changelogDialog).toBeInTheDocument();
    expect(
      screen.getByText("Smart Auto-Updater, Shortcuts Sheet & UI Motion Polish"),
    ).toBeInTheDocument();
    expect(screen.getByText("Configurable Tray Left-Click Action")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Changelog" })).not.toBeInTheDocument();
    });
  });

  it("opens Keyboard Shortcuts dialog via ? key and footer button", async () => {
    render(<App />);

    fireEvent.keyDown(window, { key: "?" });
    expect(await screen.findByRole("dialog", { name: "Keyboard Shortcuts" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Keyboard Shortcuts" })).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    expect(await screen.findByRole("dialog", { name: "Keyboard Shortcuts" })).toBeInTheDocument();
  });

  it("auto-opens What's New dialog once after an update and toggles earlier releases", async () => {
    localStorage.setItem(LAST_SEEN_VERSION_KEY, "0.5.12");
    render(<App />);

    const dialog = await screen.findByRole("dialog", { name: "What's New" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText("Updated from v0.5.12")).toBeInTheDocument();
    expect(
      screen.getByText("Global Scroll HUD Shortcuts & Manual Frame Snap Feedback"),
    ).toBeInTheDocument();
    expect(localStorage.getItem(LAST_SEEN_VERSION_KEY)).toBe("0.5.13");

    const toggleBtn = screen.getByRole("button", { name: /Show earlier releases/i });
    fireEvent.click(toggleBtn);
    expect(
      screen.getByText("Blank White Window Fix & WebView2 Surface Recovery"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Got it/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "What's New" })).not.toBeInTheDocument();
    });
  });

  it("auto-opens What's New once when upgrading from a pre-changelog install", async () => {
    localStorage.setItem("scrollforge_theme", "dark");
    render(<App />);

    const dialog = await screen.findByRole("dialog", { name: "What's New" });
    expect(dialog).toBeInTheDocument();
    expect(localStorage.getItem(LAST_SEEN_VERSION_KEY)).toBe("0.5.13");
  });

  it("renders RegionSelectorView with target modes, scroll/snap switch, and keyboard switching", async () => {
    const spy = vi.spyOn(tauriApi, "getSelectorBackdrop").mockResolvedValueOnce({
      image_base64: "",
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      windows: [
        {
          hwnd: 123,
          title: "Editor Window",
          rect: { x: 120, y: 80, width: 1100, height: 760 },
        },
      ],
      monitors: [
        {
          index: 1,
          name: "Display 1",
          is_primary: true,
          rect: { x: 0, y: 0, width: 1920, height: 1080 },
          scale_factor: 1,
        },
      ],
      last_region: { x: 200, y: 120, width: 640, height: 480 },
    });
    try {
      render(<RegionSelectorView />);
      const regionRadio = await screen.findByRole("radio", { name: /Region/i });
      const windowRadio = screen.getByRole("radio", { name: /Window/i });
      const fullRadio = screen.getByRole("radio", { name: /Full Screen/i });
      const scrollRadio = screen.getByRole("radio", { name: /Scroll/i });
      const snapRadio = screen.getByRole("radio", { name: /Snap/i });

      expect(regionRadio).toHaveAttribute("aria-checked", "true");
      expect(scrollRadio).toHaveAttribute("aria-checked", "true");
      expect(await screen.findByRole("button", { name: /Last/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /3s/i })).toBeInTheDocument();

      expect(document.querySelector(".selector-seg-kbd")).toBeInTheDocument();
      fireEvent.keyDown(window, { key: "s" });
      expect(snapRadio).toHaveAttribute("aria-checked", "true");
      fireEvent.keyDown(window, { key: "Unidentified", code: "KeyS" });
      expect(scrollRadio).toHaveAttribute("aria-checked", "true");

      fireEvent.click(windowRadio);
      expect(windowRadio).toHaveAttribute("aria-checked", "true");
      expect(screen.getByText("Editor Window")).toBeInTheDocument();
      expect(screen.getByText("1100 x 760 px")).toBeInTheDocument();

      fireEvent.click(fullRadio);
      expect(fullRadio).toHaveAttribute("aria-checked", "true");
      expect(screen.getByText("Display 1 (Primary)")).toBeInTheDocument();

      fireEvent.click(snapRadio);
      expect(snapRadio).toHaveAttribute("aria-checked", "true");

      fireEvent.keyDown(window, { key: "1" });
      expect(regionRadio).toHaveAttribute("aria-checked", "true");
    } finally {
      spy.mockRestore();
    }
  });

  it("supports drag-through from toolbar buttons, proximity shrink, and dock flipping", async () => {
    const backdropSpy = vi.spyOn(tauriApi, "getSelectorBackdrop").mockResolvedValueOnce({
      image_base64: "",
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      windows: [],
      monitors: [
        {
          index: 1,
          name: "Display 1",
          is_primary: true,
          rect: { x: 0, y: 0, width: 1920, height: 1080 },
          scale_factor: 1,
        },
      ],
      last_region: null,
    });
    const scrollSpy = vi.spyOn(tauriApi, "startScrollCapture").mockResolvedValueOnce(undefined);
    try {
      render(<RegionSelectorView />);
      const bar = await screen.findByRole("toolbar", { name: "Capture selector controls" });
      const rectSpy = vi.spyOn(bar, "getBoundingClientRect").mockReturnValue({
        left: 380,
        top: 14,
        right: 900,
        bottom: 54,
        width: 520,
        height: 40,
        x: 380,
        y: 14,
        toJSON: () => ({}),
      });

      // Proximity shrink when cursor approaches within 56px outside toolbar
      fireEvent.mouseMove(window, { clientX: 600, clientY: 90 });
      expect(bar).toHaveClass("is-near");
      fireEvent.mouseMove(window, { clientX: 600, clientY: 200 });
      expect(bar).not.toHaveClass("is-near");

      // Space & flip button toggle bottom/top docking
      fireEvent.keyDown(window, { key: " " });
      expect(bar).toHaveClass("is-bottom");
      const flipBtn = screen.getByRole("button", { name: "Move toolbar to top" });
      fireEvent.click(flipBtn);
      expect(bar).not.toHaveClass("is-bottom");

      // Dragging > 5px starting on Window radio initiates Region drag instead of switching mode
      const regionRadio = screen.getByRole("radio", { name: /Region/i });
      const windowRadio = screen.getByRole("radio", { name: /Window/i });
      fireEvent.mouseDown(windowRadio, { button: 0, clientX: 520, clientY: 32 });
      fireEvent.mouseMove(window, { clientX: 740, clientY: 232 });
      fireEvent.click(windowRadio);
      expect(regionRadio).toHaveAttribute("aria-checked", "true");
      expect(windowRadio).toHaveAttribute("aria-checked", "false");
      expect(bar).toHaveClass("is-hidden");
      expect(screen.getByText(/\d+ x \d+ px/)).toBeInTheDocument();

      fireEvent.mouseUp(window, { button: 0, clientX: 740, clientY: 232 });
      expect(scrollSpy).toHaveBeenCalledTimes(1);
      rectSpy.mockRestore();
    } finally {
      scrollSpy.mockRestore();
      backdropSpy.mockRestore();
    }
  });

  it("shows live Scroll/Snap label on the drag badge when pressing S mid-drag", async () => {
    const backdropSpy = vi.spyOn(tauriApi, "getSelectorBackdrop").mockResolvedValueOnce({
      image_base64: "",
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      windows: [],
      monitors: [],
      last_region: null,
    });
    try {
      const { container } = render(<RegionSelectorView />);
      await screen.findByRole("toolbar", { name: "Capture selector controls" });
      fireEvent.mouseDown(container.firstChild as Element, { button: 0, clientX: 100, clientY: 300 });
      fireEvent.mouseMove(window, { clientX: 400, clientY: 500 });
      expect(screen.getByText(/\d+ x \d+ px \u00b7 Scroll/)).toBeInTheDocument();
      fireEvent.keyDown(window, { key: "s" });
      expect(screen.getByText(/\d+ x \d+ px \u00b7 Snap/)).toBeInTheDocument();
    } finally {
      backdropSpy.mockRestore();
    }
  });

  it("shows Bottom or Top reached indicator in CaptureHudView after auto-stop", async () => {
    const base = {
      frames: 4,
      width: 900,
      height: 700,
      auto_scroll: false,
      reached_bottom: true,
      reached_limit: false,
    };
    const spy = vi
      .spyOn(tauriApi, "getCaptureStatus")
      .mockResolvedValueOnce({ ...base, scroll_up: false })
      .mockResolvedValueOnce({ ...base, scroll_up: true });
    try {
      const first = render(<CaptureHudView />);
      expect(await screen.findByText(/Frames: 4 \u00b7 Bottom reached \(F10\)/)).toBeInTheDocument();
      first.unmount();
      render(<CaptureHudView />);
      expect(await screen.findByText(/Frames: 4 \u00b7 Top reached \(F10\)/)).toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it("shows +1 and Same feedback on CaptureHudView manual snap and supports A/D shortcuts", async () => {
    const base = {
      frames: 1,
      width: 900,
      height: 700,
      auto_scroll: false,
      scroll_up: false,
      reached_bottom: false,
      reached_limit: false,
    };
    const statusSpy = vi.spyOn(tauriApi, "getCaptureStatus").mockResolvedValue(base);
    const snapSpy = vi
      .spyOn(tauriApi, "manualSnap")
      .mockResolvedValueOnce({ ...base, frames: 2, last_snap_result: "added", snap_seq: 1 })
      .mockResolvedValueOnce({ ...base, frames: 2, last_snap_result: "unchanged", snap_seq: 2 });
    const autoSpy = vi
      .spyOn(tauriApi, "setAutoScroll")
      .mockResolvedValue({ ...base, auto_scroll: true });
    const dirSpy = vi
      .spyOn(tauriApi, "setAutoScrollDirection")
      .mockResolvedValue({ ...base, scroll_up: true });
    try {
      render(<CaptureHudView />);
      const snapBtn = await screen.findByRole("button", { name: /\+ Frame/i });
      expect(screen.getByText("Alt+A")).toBeInTheDocument();
      expect(screen.getByText("Alt+S")).toBeInTheDocument();

      fireEvent.click(snapBtn);
      expect(await screen.findByText("+1")).toBeInTheDocument();

      fireEvent.click(snapBtn);
      expect(await screen.findByText("Same")).toBeInTheDocument();

      fireEvent.keyDown(window, { key: "a" });
      expect(autoSpy).toHaveBeenCalledWith(true);

      fireEvent.keyDown(window, { key: "d" });
      expect(dirSpy).toHaveBeenCalledWith(true);
    } finally {
      statusSpy.mockRestore();
      snapSpy.mockRestore();
      autoSpy.mockRestore();
      dirSpy.mockRestore();
    }
  });

  it("renders CaptureCountdownView with initial remaining seconds", () => {
    window.location.hash = "#/capture-countdown?secs=5";
    render(<CaptureCountdownView />);
    expect(screen.getByText("Capturing in 5s")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Cancel/i })).toBeInTheDocument();
    window.location.hash = "";
  });

  it("honors initial_action from backdrop, shows cursor mode badge, and invokes quickOcrRegion in OCR mode", async () => {
    const backdropSpy = vi.spyOn(tauriApi, "getSelectorBackdrop").mockResolvedValueOnce({
      image_base64: "",
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      windows: [],
      monitors: [],
      last_region: null,
      initial_action: "snap",
    });
    const ocrSpy = vi.spyOn(tauriApi, "quickOcrRegion").mockResolvedValueOnce({
      text: "Hello OCR",
      lines: 1,
      chars: 9,
      language: "en-US",
    });
    try {
      const { container } = render(<RegionSelectorView />);
      const snapRadio = await screen.findByRole("radio", { name: /Snap/i });
      const ocrRadio = screen.getByRole("radio", { name: /OCR/i });
      await waitFor(() => {
        expect(snapRadio).toHaveAttribute("aria-checked", "true");
      });

      // Moving mouse in region mode displays cursor loupe with active SNAP badge.
      fireEvent.mouseMove(window, { clientX: 300, clientY: 300 });
      expect(document.querySelector(".selector-mode-tag.is-snap")).toBeInTheDocument();

      // Pressing O switches to OCR mode and updates the cursor badge.
      fireEvent.keyDown(window, { key: "o" });
      expect(ocrRadio).toHaveAttribute("aria-checked", "true");
      expect(document.querySelector(".selector-mode-tag.is-ocr")).toBeInTheDocument();

      // Dragging a region in OCR mode dispatches quickOcrRegion.
      fireEvent.mouseDown(container.firstChild as Element, { button: 0, clientX: 100, clientY: 200 });
      fireEvent.mouseMove(window, { clientX: 360, clientY: 380 });
      fireEvent.mouseUp(window, { button: 0, clientX: 360, clientY: 380 });
      expect(ocrSpy).toHaveBeenCalledTimes(1);
    } finally {
      ocrSpy.mockRestore();
      backdropSpy.mockRestore();
    }
  });

  it("renders QuickToastView for Snap Quick Copy and OCR results and invokes toast actions", async () => {
    const stateSpy = vi.spyOn(tauriApi, "getQuickToastState").mockResolvedValueOnce({
      seq: 1,
      kind: "snap",
      title: "Copied to clipboard",
      subtitle: "1280 x 720 px · Ready to paste",
      theme: "dark",
      thumb_base64: "AAAA",
      width: 1280,
      height: 720,
      filename: "ScrollForge_snap.png",
      ocr_text: null,
      ocr_lines: 0,
      ocr_chars: 0,
      ocr_language: null,
      saved_path: null,
      has_capture: true,
    });
    const actionSpy = vi.spyOn(tauriApi, "runQuickToastAction").mockResolvedValueOnce({
      seq: 2,
      kind: "ocr",
      title: "Text copied to clipboard",
      subtitle: "2 lines · 24 chars · en-US",
      theme: "dark",
      thumb_base64: "AAAA",
      width: 1280,
      height: 720,
      filename: "ScrollForge_snap.png",
      ocr_text: "Extracted line 1\nLine 2",
      ocr_lines: 2,
      ocr_chars: 24,
      ocr_language: "en-US",
      saved_path: null,
      has_capture: true,
    });

    try {
      render(<QuickToastView />);
      expect(await screen.findByText("Copied to clipboard")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Edit/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Pin/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Save/i })).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /^OCR$/i }));
      expect(actionSpy).toHaveBeenCalledWith("ocr");
      expect(await screen.findByText("Text copied to clipboard")).toBeInTheDocument();
      expect(screen.getByText(/Extracted line 1/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Copy text/i })).toBeInTheDocument();
    } finally {
      actionSpy.mockRestore();
      stateSpy.mockRestore();
    }
  });
});
