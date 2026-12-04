use crate::settings::ParsedHotkey;
use image::RgbaImage;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy)]
pub struct HotkeyRegistrationResult {
    pub primary_ok: bool,
    pub secondary_ok: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct LogicalRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct VirtualBounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct CaptureRegion {
    pub logical: LogicalRect,
    pub physical: LogicalRect,
    pub scale_factor: f64,
}

pub fn frame_diff_mae(a: &RgbaImage, b: &RgbaImage) -> f32 {
    if a.dimensions() != b.dimensions() {
        return 999.0;
    }
    let w = a.width() as usize;
    let h = a.height() as usize;
    let ar = a.as_raw();
    let br = b.as_raw();
    let stride = w * 4;
    let mut sum = 0u64;
    let mut count = 0u64;
    let mut y = 0usize;
    while y < h {
        let ro = y * stride;
        let mut x = 0usize;
        while x < w {
            let p = ro + x * 4;
            sum += (ar[p] as i32 - br[p] as i32).unsigned_abs() as u64;
            sum += (ar[p + 1] as i32 - br[p + 1] as i32).unsigned_abs() as u64;
            sum += (ar[p + 2] as i32 - br[p + 2] as i32).unsigned_abs() as u64;
            count += 3;
            x += 4;
        }
        y += 4;
    }
    if count == 0 {
        0.0
    } else {
        (sum as f32) / (count as f32)
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::thread;
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Dwm::{
        DwmFlush, DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED,
    };
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
        EnumDisplayMonitors, GetDC, GetDIBits, GetMonitorInfoW, MonitorFromPoint, ReleaseDC,
        SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC,
        HMONITOR, MONITORINFO, MONITOR_DEFAULTTONEAREST, SRCCOPY,
    };
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, RegisterHotKey, SendInput, UnregisterHotKey, HOT_KEY_MODIFIERS, INPUT,
        INPUT_0, INPUT_MOUSE, MOD_NOREPEAT, MOUSEEVENTF_WHEEL, MOUSEINPUT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, GetForegroundWindow, GetMessageW, GetSystemMetrics,
        GetWindowDisplayAffinity, PeekMessageW, PostThreadMessageW, SetCursorPos,
        SetWindowDisplayAffinity, MSG, PM_NOREMOVE, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
        SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, WINDOW_DISPLAY_AFFINITY, WM_APP, WM_HOTKEY,
    };

    struct ScreenDcGuard(HDC);
    impl Drop for ScreenDcGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    ReleaseDC(HWND::default(), self.0);
                }
            }
        }
    }

    struct MemDcGuard(HDC);
    impl Drop for MemDcGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = DeleteDC(self.0);
                }
            }
        }
    }

    struct BitmapGuard(HBITMAP);
    impl Drop for BitmapGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = DeleteObject(self.0);
                }
            }
        }
    }

    pub fn get_virtual_screen_bounds() -> VirtualBounds {
        unsafe {
            let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let width = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
            let height = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
            VirtualBounds { x, y, width, height }
        }
    }

    pub fn get_scale_for_point(phys_x: i32, phys_y: i32) -> f64 {
        unsafe {
            let pt = windows::Win32::Foundation::POINT { x: phys_x, y: phys_y };
            let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            let mut dpi_x = 96u32;
            let mut dpi_y = 96u32;
            if GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y).is_ok() && dpi_x > 0 {
                return (dpi_x as f64) / 96.0;
            }
            1.0
        }
    }

    pub fn get_monitor_work_rect_physical(phys_x: i32, phys_y: i32) -> LogicalRect {
        unsafe {
            let pt = POINT { x: phys_x, y: phys_y };
            let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                rcMonitor: RECT::default(),
                rcWork: RECT::default(),
                dwFlags: 0,
            };
            if GetMonitorInfoW(hmon, &mut info).as_bool() {
                let r = info.rcWork;
                return LogicalRect {
                    x: r.left,
                    y: r.top,
                    width: (r.right - r.left).max(1),
                    height: (r.bottom - r.top).max(1),
                };
            }
            LogicalRect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            }
        }
    }

    unsafe extern "system" fn enum_monitor_cb(
        hmon: HMONITOR,
        _hdc: HDC,
        _rc: *mut RECT,
        data: LPARAM,
    ) -> BOOL {
        let out = &mut *(data.0 as *mut Vec<LogicalRect>);
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            rcMonitor: RECT::default(),
            rcWork: RECT::default(),
            dwFlags: 0,
        };
        if GetMonitorInfoW(hmon, &mut info).as_bool() {
            let r = info.rcWork;
            out.push(LogicalRect {
                x: r.left,
                y: r.top,
                width: (r.right - r.left).max(1),
                height: (r.bottom - r.top).max(1),
            });
        }
        BOOL(1)
    }

    pub fn get_all_monitor_work_rects_physical() -> Vec<LogicalRect> {
        let mut rects = Vec::new();
        unsafe {
            let ptr = (&mut rects as *mut Vec<LogicalRect>) as isize;
            let _ = EnumDisplayMonitors(HDC::default(), None, Some(enum_monitor_cb), LPARAM(ptr));
        }
        rects
    }

    pub fn get_monitor_available_logical_rect(phys_x: i32, phys_y: i32, scale: f64) -> LogicalRect {
        let r = get_monitor_work_rect_physical(phys_x, phys_y);
        let s = if scale > 0.0 { scale } else { 1.0 };
        LogicalRect {
            x: ((r.x as f64) / s).round() as i32,
            y: ((r.y as f64) / s).round() as i32,
            width: ((r.width as f64) / s).round() as i32,
            height: ((r.height as f64) / s).round() as i32,
        }
    }

    pub fn grab_physical_rgba(x: i32, y: i32, width: i32, height: i32) -> Result<RgbaImage, String> {
        if width <= 0 || height <= 0 {
            return Err("Capture dimensions must be positive".to_string());
        }
        unsafe {
            let screen_dc = GetDC(HWND::default());
            if screen_dc.is_invalid() {
                return Err("Failed to acquire screen DC".to_string());
            }
            let _screen_guard = ScreenDcGuard(screen_dc);

            let mem_dc = CreateCompatibleDC(screen_dc);
            if mem_dc.is_invalid() {
                return Err("Failed to create memory DC".to_string());
            }
            let _mem_guard = MemDcGuard(mem_dc);

            let bmp = CreateCompatibleBitmap(screen_dc, width, height);
            if bmp.is_invalid() {
                return Err("Failed to create compatible bitmap".to_string());
            }
            let _bmp_guard = BitmapGuard(bmp);

            let old_obj = SelectObject(mem_dc, bmp);
            let blt_res = BitBlt(mem_dc, 0, 0, width, height, screen_dc, x, y, SRCCOPY);
            if blt_res.is_err() {
                SelectObject(mem_dc, old_obj);
                return Err("Windows BitBlt screen capture failed".to_string());
            }

            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: -height, // top-down DIB
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                bmiColors: [Default::default()],
            };

            let mut bgra = vec![0u8; (width as usize) * (height as usize) * 4];
            let copied = GetDIBits(
                mem_dc,
                bmp,
                0,
                height as u32,
                Some(bgra.as_mut_ptr().cast()),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            SelectObject(mem_dc, old_obj);

            if copied == 0 {
                return Err("GetDIBits failed to read captured pixels".to_string());
            }

            // Convert BGRA -> opaque RGBA
            for chunk in bgra.as_chunks_mut::<4>().0 {
                chunk.swap(0, 2);
                chunk[3] = 255;
            }

            RgbaImage::from_raw(width as u32, height as u32, bgra)
                .ok_or_else(|| "Captured buffer size mismatch".to_string())
        }
    }

    pub fn set_hwnd_capture_excluded(hwnd: isize, excluded: bool) -> bool {
        if hwnd == 0 {
            return false;
        }
        unsafe {
            // WDA_EXCLUDEFROMCAPTURE = 0x00000011, WDA_NONE = 0x00000000
            let affinity = if excluded { 0x0000_0011 } else { 0 };
            SetWindowDisplayAffinity(HWND(hwnd as _), WINDOW_DISPLAY_AFFINITY(affinity)).is_ok()
        }
    }

    pub fn get_hwnd_display_affinity(hwnd: isize) -> Option<u32> {
        if hwnd == 0 {
            return None;
        }
        unsafe {
            let mut affinity = 0u32;
            if GetWindowDisplayAffinity(HWND(hwnd as _), &mut affinity).is_ok() {
                Some(affinity)
            } else {
                None
            }
        }
    }

    pub fn exclude_hwnd_from_capture(hwnd: isize) -> bool {
        set_hwnd_capture_excluded(hwnd, true)
    }

    pub fn disable_dwm_transitions(hwnd: isize) {
        if hwnd == 0 {
            return;
        }
        unsafe {
            let val = BOOL(1);
            let _ = DwmSetWindowAttribute(
                HWND(hwnd as _),
                DWMWA_TRANSITIONS_FORCEDISABLED,
                (&val as *const BOOL).cast::<c_void>(),
                size_of::<BOOL>() as u32,
            );
        }
    }

    pub fn dwm_flush() {
        unsafe {
            let _ = DwmFlush();
        }
    }

    pub fn is_key_pressed(vk: i32) -> bool {
        unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
    }

    pub fn get_key_state_flags(vk: i32) -> (bool, bool) {
        unsafe {
            let s = GetAsyncKeyState(vk) as u16;
            ((s & 0x8000) != 0, (s & 0x0001) != 0)
        }
    }

    pub fn get_foreground_hwnd() -> isize {
        unsafe { GetForegroundWindow().0 as isize }
    }

    const WM_REBIND_HOTKEYS: u32 = WM_APP + 1;

    struct RebindRequest {
        primary: Option<ParsedHotkey>,
        secondary: Option<ParsedHotkey>,
        reply: std::sync::mpsc::Sender<Result<(), String>>,
    }

    pub struct HotkeyHandle {
        thread_id: u32,
        tx: std::sync::Mutex<std::sync::mpsc::Sender<RebindRequest>>,
    }

    impl HotkeyHandle {
        pub fn rebind(
            &self,
            primary: Option<ParsedHotkey>,
            secondary: Option<ParsedHotkey>,
        ) -> Result<(), String> {
            if self.thread_id == 0 {
                return Err("Global hotkey listener did not initialize".to_string());
            }
            let (reply_tx, reply_rx) = std::sync::mpsc::channel();
            {
                let guard = self
                    .tx
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                guard
                    .send(RebindRequest {
                        primary,
                        secondary,
                        reply: reply_tx,
                    })
                    .map_err(|_| "Global hotkey listener is not running".to_string())?;
            }
            unsafe {
                PostThreadMessageW(
                    self.thread_id,
                    WM_REBIND_HOTKEYS,
                    WPARAM(0),
                    LPARAM(0),
                )
                .map_err(|_| "Failed to notify hotkey listener".to_string())?;
            }
            reply_rx
                .recv_timeout(std::time::Duration::from_secs(2))
                .map_err(|_| "Timed out while updating global hotkeys".to_string())?
        }
    }

    unsafe fn register_hotkey_slot(id: i32, hk: Option<&ParsedHotkey>) -> Result<(), String> {
        let Some(hk) = hk else {
            return Ok(());
        };
        RegisterHotKey(
            HWND::default(),
            id,
            HOT_KEY_MODIFIERS(hk.modifiers | MOD_NOREPEAT.0),
            hk.vk,
        )
        .map_err(|_| {
            format!(
                "Hotkey '{}' is already registered by another app.",
                hk.canonical
            )
        })
    }

    pub fn spawn_global_hotkey_listener<F, S>(
        initial_primary: Option<ParsedHotkey>,
        initial_secondary: Option<ParsedHotkey>,
        on_capture: F,
        on_status: S,
    ) -> HotkeyHandle
    where
        F: Fn() + Send + 'static,
        S: FnOnce(HotkeyRegistrationResult) + Send + 'static,
    {
        let (tid_tx, tid_rx) = std::sync::mpsc::channel();
        let (req_tx, req_rx) = std::sync::mpsc::channel::<RebindRequest>();

        thread::spawn(move || unsafe {
            let mut peek = MSG::default();
            let _ = PeekMessageW(&mut peek, HWND::default(), 0, 0, PM_NOREMOVE);
            let tid = GetCurrentThreadId();
            let _ = tid_tx.send(tid);

            let mut current_primary = initial_primary;
            let mut current_secondary = initial_secondary;

            let primary_ok = if current_primary.is_some() {
                let ok = register_hotkey_slot(1, current_primary.as_ref()).is_ok();
                if !ok {
                    eprintln!("ScrollForge: failed to register primary global hotkey");
                    current_primary = None;
                }
                ok
            } else {
                true
            };

            let secondary_ok = if current_secondary.is_some() {
                let ok = register_hotkey_slot(2, current_secondary.as_ref()).is_ok();
                if !ok {
                    eprintln!("ScrollForge: failed to register secondary global hotkey");
                    current_secondary = None;
                }
                ok
            } else {
                true
            };

            on_status(HotkeyRegistrationResult {
                primary_ok,
                secondary_ok,
            });

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
                if msg.message == WM_HOTKEY {
                    on_capture();
                } else if msg.message == WM_REBIND_HOTKEYS {
                    while let Ok(req) = req_rx.try_recv() {
                        let _ = UnregisterHotKey(HWND::default(), 1);
                        let _ = UnregisterHotKey(HWND::default(), 2);

                        if let Err(err) = register_hotkey_slot(1, req.primary.as_ref()) {
                            let _ = register_hotkey_slot(1, current_primary.as_ref());
                            let _ = register_hotkey_slot(2, current_secondary.as_ref());
                            let _ = req.reply.send(Err(err));
                            continue;
                        }
                        if let Err(err) = register_hotkey_slot(2, req.secondary.as_ref()) {
                            let _ = UnregisterHotKey(HWND::default(), 1);
                            let _ = register_hotkey_slot(1, current_primary.as_ref());
                            let _ = register_hotkey_slot(2, current_secondary.as_ref());
                            let _ = req.reply.send(Err(err));
                            continue;
                        }

                        current_primary = req.primary;
                        current_secondary = req.secondary;
                        let _ = req.reply.send(Ok(()));
                    }
                }
            }
        });

        let thread_id = tid_rx.recv().unwrap_or(0);
        HotkeyHandle {
            thread_id,
            tx: std::sync::Mutex::new(req_tx),
        }
    }

    pub fn send_mouse_wheel_at(phys_x: i32, phys_y: i32, delta: i32) {
        unsafe {
            let mut prev = POINT::default();
            let had_prev = GetCursorPos(&mut prev).is_ok();
            let _ = SetCursorPos(phys_x, phys_y);
            let input = INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: 0,
                        dy: 0,
                        mouseData: delta as u32,
                        dwFlags: MOUSEEVENTF_WHEEL,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            };
            SendInput(&[input], size_of::<INPUT>() as i32);
            if had_prev {
                let _ = SetCursorPos(prev.x, prev.y);
            }
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn get_virtual_screen_bounds() -> VirtualBounds {
        VirtualBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }
    }

    pub fn get_scale_for_point(_phys_x: i32, _phys_y: i32) -> f64 {
        1.0
    }

    pub fn get_monitor_work_rect_physical(_phys_x: i32, _phys_y: i32) -> LogicalRect {
        LogicalRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }
    }

    pub fn get_all_monitor_work_rects_physical() -> Vec<LogicalRect> {
        vec![LogicalRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }]
    }

    pub fn get_monitor_available_logical_rect(_phys_x: i32, _phys_y: i32, _scale: f64) -> LogicalRect {
        LogicalRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }
    }

    pub fn grab_physical_rgba(_x: i32, _y: i32, _width: i32, _height: i32) -> Result<RgbaImage, String> {
        Err("Screen capture is only supported on Windows".to_string())
    }

    pub fn set_hwnd_capture_excluded(_hwnd: isize, _excluded: bool) -> bool {
        false
    }

    pub fn get_hwnd_display_affinity(_hwnd: isize) -> Option<u32> {
        None
    }

    pub fn exclude_hwnd_from_capture(_hwnd: isize) -> bool {
        false
    }

    pub fn disable_dwm_transitions(_hwnd: isize) {}

    pub fn dwm_flush() {}

    pub fn is_key_pressed(_vk: i32) -> bool {
        false
    }

    pub fn get_key_state_flags(_vk: i32) -> (bool, bool) {
        (false, false)
    }

    pub fn get_foreground_hwnd() -> isize {
        0
    }

    pub struct HotkeyHandle;

    impl HotkeyHandle {
        pub fn rebind(
            &self,
            _primary: Option<ParsedHotkey>,
            _secondary: Option<ParsedHotkey>,
        ) -> Result<(), String> {
            Ok(())
        }
    }

    pub fn spawn_global_hotkey_listener<F, S>(
        _initial_primary: Option<ParsedHotkey>,
        _initial_secondary: Option<ParsedHotkey>,
        _on_capture: F,
        on_status: S,
    ) -> HotkeyHandle
    where
        F: Fn() + Send + 'static,
        S: FnOnce(HotkeyRegistrationResult) + Send + 'static,
    {
        on_status(HotkeyRegistrationResult {
            primary_ok: false,
            secondary_ok: false,
        });
        HotkeyHandle
    }

    pub fn send_mouse_wheel_at(_phys_x: i32, _phys_y: i32, _delta: i32) {}
}

pub use platform::{
    disable_dwm_transitions, dwm_flush, exclude_hwnd_from_capture,
    get_all_monitor_work_rects_physical, get_foreground_hwnd, get_hwnd_display_affinity,
    get_key_state_flags, get_monitor_available_logical_rect, get_monitor_work_rect_physical,
    get_scale_for_point, get_virtual_screen_bounds, grab_physical_rgba, is_key_pressed,
    send_mouse_wheel_at, set_hwnd_capture_excluded, spawn_global_hotkey_listener, HotkeyHandle,
};

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn frame_diff_mae_detects_identical_and_changed_frames() {
        let a = RgbaImage::from_pixel(64, 64, Rgba([20, 30, 40, 255]));
        let b = a.clone();
        assert_eq!(frame_diff_mae(&a, &b), 0.0);

        let c = RgbaImage::from_pixel(64, 64, Rgba([120, 130, 140, 255]));
        assert!((frame_diff_mae(&a, &c) - 100.0).abs() < 0.01);
    }

    #[test]
    fn exclude_hwnd_zero_safely_returns_false() {
        assert!(!exclude_hwnd_from_capture(0));
    }
}
