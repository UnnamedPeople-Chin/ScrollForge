use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

pub const HOTKEY_MOD_ALT: u32 = 0x0001;
pub const HOTKEY_MOD_CONTROL: u32 = 0x0002;
pub const HOTKEY_MOD_SHIFT: u32 = 0x0004;
pub const HOTKEY_MOD_WIN: u32 = 0x0008;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHotkey {
    pub modifiers: u32,
    pub vk: u32,
    pub canonical: String,
}

pub fn parse_hotkey_spec(raw: &str) -> Result<ParsedHotkey, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Hotkey cannot be empty".to_string());
    }

    let mut mods = 0u32;
    let mut key: Option<(u32, String, bool)> = None;

    for part in trimmed.split('+') {
        let tok = part.trim();
        if tok.is_empty() {
            return Err("Invalid hotkey format: empty key segment".to_string());
        }
        let lower = tok.to_ascii_lowercase();
        match lower.as_str() {
            "ctrl" | "control" => mods |= HOTKEY_MOD_CONTROL,
            "alt" => mods |= HOTKEY_MOD_ALT,
            "shift" => mods |= HOTKEY_MOD_SHIFT,
            "win" | "super" | "meta" | "cmd" => mods |= HOTKEY_MOD_WIN,
            _ => {
                if key.is_some() {
                    return Err("Hotkey may only include one main trigger key".to_string());
                }
                let mapped = map_key_token(&lower, tok)?;
                key = Some(mapped);
            }
        }
    }

    let (vk, key_name, requires_modifier) =
        key.ok_or_else(|| "Include a trigger key along with modifier keys".to_string())?;

    if requires_modifier && (mods & (HOTKEY_MOD_CONTROL | HOTKEY_MOD_ALT | HOTKEY_MOD_WIN)) == 0 {
        return Err(format!("Include Ctrl, Alt, or Win with '{key_name}'"));
    }

    let mut canonical_parts = Vec::new();
    if (mods & HOTKEY_MOD_CONTROL) != 0 {
        canonical_parts.push("Ctrl".to_string());
    }
    if (mods & HOTKEY_MOD_ALT) != 0 {
        canonical_parts.push("Alt".to_string());
    }
    if (mods & HOTKEY_MOD_SHIFT) != 0 {
        canonical_parts.push("Shift".to_string());
    }
    if (mods & HOTKEY_MOD_WIN) != 0 {
        canonical_parts.push("Win".to_string());
    }
    canonical_parts.push(key_name);

    Ok(ParsedHotkey {
        modifiers: mods,
        vk,
        canonical: canonical_parts.join("+"),
    })
}

fn map_key_token(lower: &str, original: &str) -> Result<(u32, String, bool), String> {
    if let Some(num_str) = lower.strip_prefix('f') {
        if let Ok(n) = num_str.parse::<u32>() {
            if (1..=12).contains(&n) {
                if n == 10 {
                    return Err("F10 is reserved for Finish & Stitch".to_string());
                }
                return Ok((0x70 + (n - 1), format!("F{n}"), false));
            }
        }
    }

    match lower {
        "esc" | "escape" => return Err("Escape is reserved for canceling capture".to_string()),
        "printscreen" | "prtsc" | "prntscrn" | "snapshot" => {
            return Ok((0x2C, "PrintScreen".to_string(), false))
        }
        "pause" | "break" => return Ok((0x13, "Pause".to_string(), false)),
        "insert" | "ins" => return Ok((0x2D, "Insert".to_string(), true)),
        "delete" | "del" => return Ok((0x2E, "Delete".to_string(), true)),
        "home" => return Ok((0x24, "Home".to_string(), true)),
        "end" => return Ok((0x23, "End".to_string(), true)),
        "pageup" | "pgup" => return Ok((0x21, "PageUp".to_string(), true)),
        "pagedown" | "pgdn" => return Ok((0x22, "PageDown".to_string(), true)),
        "space" | "spacebar" => return Ok((0x20, "Space".to_string(), true)),
        _ => {}
    }

    if lower.len() == 1 {
        if let Some(ch) = lower.chars().next() {
            let up = ch.to_ascii_uppercase();
            if up.is_ascii_uppercase() || up.is_ascii_digit() {
                return Ok((u32::from(up), up.to_string(), true));
            }
        }
    }

    Err(format!("Unsupported hotkey key: '{original}'"))
}

fn default_auto_scroll_speed() -> String {
    "normal".to_string()
}

fn default_capture_hotkey() -> String {
    "F9".to_string()
}

fn default_capture_hotkey_alt() -> String {
    "F8".to_string()
}

fn default_ocr_hotkey() -> String {
    "Ctrl+Alt+O".to_string()
}

fn default_snap_after_capture() -> String {
    "studio".to_string()
}

fn default_true() -> bool {
    true
}

fn default_tray_click_action() -> String {
    "menu".to_string()
}

fn default_auto_update_mode() -> String {
    "auto_download".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AppSettings {
    pub theme: String,
    pub default_export_dir: Option<String>,
    pub stitch_min_confidence: f32,
    #[serde(default = "default_auto_scroll_speed")]
    pub auto_scroll_speed: String,
    #[serde(default)]
    pub launch_on_startup: bool,
    #[serde(default = "default_capture_hotkey")]
    pub capture_hotkey: String,
    #[serde(default = "default_capture_hotkey_alt")]
    pub capture_hotkey_alt: String,
    #[serde(default = "default_ocr_hotkey")]
    pub ocr_hotkey: String,
    #[serde(default)]
    pub replace_win_shift_s: bool,
    #[serde(default)]
    pub replace_print_screen: bool,
    #[serde(default = "default_snap_after_capture")]
    pub snap_after_capture: String,
    #[serde(default = "default_true")]
    pub check_updates_on_startup: bool,
    #[serde(default = "default_tray_click_action")]
    pub tray_click_action: String,
    #[serde(default)]
    pub auto_update_mode: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            default_export_dir: None,
            stitch_min_confidence: 0.78,
            auto_scroll_speed: default_auto_scroll_speed(),
            launch_on_startup: false,
            capture_hotkey: default_capture_hotkey(),
            capture_hotkey_alt: default_capture_hotkey_alt(),
            ocr_hotkey: default_ocr_hotkey(),
            replace_win_shift_s: false,
            replace_print_screen: false,
            snap_after_capture: default_snap_after_capture(),
            check_updates_on_startup: true,
            tray_click_action: default_tray_click_action(),
            auto_update_mode: default_auto_update_mode(),
        }
    }
}

impl AppSettings {
    pub fn normalized(mut self) -> Self {
        if self.theme != "dark" && self.theme != "light" {
            self.theme = "dark".to_string();
        }
        self.stitch_min_confidence = self.stitch_min_confidence.clamp(0.4, 0.98);
        if !matches!(self.auto_scroll_speed.as_str(), "slow" | "normal" | "fast") {
            self.auto_scroll_speed = default_auto_scroll_speed();
        }
        if !matches!(self.tray_click_action.as_str(), "menu" | "capture" | "studio") {
            self.tray_click_action = default_tray_click_action();
        }
        if self.auto_update_mode.is_empty() {
            self.auto_update_mode = if self.check_updates_on_startup {
                default_auto_update_mode()
            } else {
                "manual".to_string()
            };
        }
        if !matches!(
            self.auto_update_mode.as_str(),
            "auto_download" | "notify" | "manual"
        ) {
            self.auto_update_mode = default_auto_update_mode();
        }
        self.check_updates_on_startup = self.auto_update_mode != "manual";
        self.capture_hotkey = parse_hotkey_spec(&self.capture_hotkey)
            .map(|p| p.canonical)
            .unwrap_or_else(|_| default_capture_hotkey());

        let alt_trimmed = self.capture_hotkey_alt.trim();
        if alt_trimmed.is_empty() {
            self.capture_hotkey_alt = String::new();
        } else {
            let parsed_alt = parse_hotkey_spec(alt_trimmed)
                .map(|p| p.canonical)
                .unwrap_or_else(|_| default_capture_hotkey_alt());
            self.capture_hotkey_alt = if parsed_alt == self.capture_hotkey {
                String::new()
            } else {
                parsed_alt
            };
        }

        let ocr_trimmed = self.ocr_hotkey.trim();
        if ocr_trimmed.is_empty() {
            self.ocr_hotkey = String::new();
        } else {
            let parsed_ocr = parse_hotkey_spec(ocr_trimmed)
                .map(|p| p.canonical)
                .unwrap_or_else(|_| default_ocr_hotkey());
            self.ocr_hotkey =
                if parsed_ocr == self.capture_hotkey || parsed_ocr == self.capture_hotkey_alt {
                    String::new()
                } else {
                    parsed_ocr
                };
        }

        if !matches!(self.snap_after_capture.as_str(), "studio" | "quick_copy") {
            self.snap_after_capture = default_snap_after_capture();
        }
        self
    }
}

pub fn format_hotkey_hint(settings: &AppSettings) -> String {
    let mut parts = vec![settings.capture_hotkey.clone()];
    let snap = if settings.replace_win_shift_s {
        "Win+Shift+S"
    } else if !settings.capture_hotkey_alt.trim().is_empty() {
        settings.capture_hotkey_alt.as_str()
    } else if settings.replace_print_screen {
        "PrintScreen"
    } else {
        ""
    };
    if !snap.is_empty() {
        parts.push(snap.to_string());
    }
    parts.join(" / ")
}

pub fn format_tray_tooltip(settings: &AppSettings) -> String {
    let hint = format_hotkey_hint(settings);
    match settings.tray_click_action.as_str() {
        "capture" => format!("ScrollForge (Left-click or {hint} to capture)"),
        "studio" => format!("ScrollForge (Click for Studio, {hint} to capture)"),
        _ => format!("ScrollForge (Click for menu, {hint} to capture)"),
    }
}

pub fn apply_launch_on_startup(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

        if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("Failed to resolve executable path: {e}"))?;
            let exe_val = format!("\"{}\"", exe.display());
            let status = std::process::Command::new("reg")
                .args(["add", RUN_KEY, "/v", "ScrollForge", "/t", "REG_SZ", "/d", &exe_val, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .map_err(|e| format!("Failed to update Windows startup entry: {e}"))?;
            if !status.success() {
                return Err("Failed to register ScrollForge in Windows startup".to_string());
            }
        } else {
            let _ = std::process::Command::new("reg")
                .args(["delete", RUN_KEY, "/v", "ScrollForge", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(())
    }
}

pub fn load_settings(path: &Path) -> AppSettings {
    let Ok(raw) = fs::read_to_string(path) else {
        return AppSettings::default();
    };
    serde_json::from_str::<AppSettings>(&raw)
        .map(AppSettings::normalized)
        .unwrap_or_default()
}

pub fn save_settings(path: &Path, settings: &AppSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create settings directory: {e}"))?;
    }
    let clean = settings.clone().normalized();
    let json = serde_json::to_string_pretty(&clean)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    fs::write(path, json).map_err(|e| format!("Failed to write settings: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_file(name: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!("scrollforge_{name}_{nanos}.json"))
    }

    #[test]
    fn roundtrip_save_and_load_normalizes_theme() {
        let path = temp_file("settings_rt");
        let input = AppSettings {
            theme: "light".to_string(),
            default_export_dir: Some("C:/Captures".to_string()),
            stitch_min_confidence: 0.85,
            auto_scroll_speed: "fast".to_string(),
            launch_on_startup: true,
            capture_hotkey: "Ctrl+Shift+X".to_string(),
            capture_hotkey_alt: "F8".to_string(),
            ocr_hotkey: "Ctrl+Alt+O".to_string(),
            replace_win_shift_s: true,
            replace_print_screen: false,
            snap_after_capture: "quick_copy".to_string(),
            check_updates_on_startup: false,
            tray_click_action: "studio".to_string(),
            auto_update_mode: "manual".to_string(),
        };
        assert!(save_settings(&path, &input).is_ok());
        let loaded = load_settings(&path);
        assert_eq!(loaded, input);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn missing_or_corrupt_file_returns_defaults() {
        let missing = temp_file("settings_missing");
        assert_eq!(load_settings(&missing), AppSettings::default());

        let corrupt = temp_file("settings_corrupt");
        let _ = fs::write(&corrupt, "{not valid json");
        assert_eq!(load_settings(&corrupt), AppSettings::default());
        let _ = fs::remove_file(&corrupt);
    }

    #[test]
    fn legacy_settings_json_applies_new_field_defaults_and_normalizes_speed() {
        let path = temp_file("settings_legacy");
        let legacy = r#"{"theme":"light","default_export_dir":null,"stitch_min_confidence":0.8}"#;
        let _ = fs::write(&path, legacy);
        let loaded = load_settings(&path);
        assert_eq!(loaded.theme, "light");
        assert_eq!(loaded.auto_scroll_speed, "normal");
        assert!(!loaded.launch_on_startup);
        assert_eq!(loaded.capture_hotkey, "F9");
        assert_eq!(loaded.capture_hotkey_alt, "F8");
        assert_eq!(loaded.ocr_hotkey, "Ctrl+Alt+O");
        assert!(!loaded.replace_win_shift_s);
        assert!(!loaded.replace_print_screen);
        assert_eq!(loaded.snap_after_capture, "studio");
        assert!(loaded.check_updates_on_startup);
        assert_eq!(loaded.tray_click_action, "menu");
        assert_eq!(loaded.auto_update_mode, "auto_download");
        let _ = fs::remove_file(&path);

        let legacy_off_path = temp_file("settings_legacy_off");
        let legacy_off = r#"{"theme":"dark","default_export_dir":null,"stitch_min_confidence":0.8,"check_updates_on_startup":false}"#;
        let _ = fs::write(&legacy_off_path, legacy_off);
        let loaded_off = load_settings(&legacy_off_path);
        assert_eq!(loaded_off.auto_update_mode, "manual");
        assert!(!loaded_off.check_updates_on_startup);
        let _ = fs::remove_file(&legacy_off_path);

        let bad_speed = AppSettings {
            auto_scroll_speed: "turbo".to_string(),
            capture_hotkey: "invalid_key".to_string(),
            capture_hotkey_alt: "F9".to_string(),
            tray_click_action: "unknown".to_string(),
            auto_update_mode: "bogus".to_string(),
            check_updates_on_startup: false,
            ..AppSettings::default()
        }
        .normalized();
        assert_eq!(bad_speed.auto_scroll_speed, "normal");
        assert_eq!(bad_speed.capture_hotkey, "F9");
        assert_eq!(bad_speed.capture_hotkey_alt, "");
        assert_eq!(bad_speed.tray_click_action, "menu");
        assert_eq!(bad_speed.auto_update_mode, "auto_download");
        assert!(bad_speed.check_updates_on_startup);

        let notify_mode = AppSettings {
            auto_update_mode: "notify".to_string(),
            check_updates_on_startup: false,
            ..AppSettings::default()
        }
        .normalized();
        assert_eq!(notify_mode.auto_update_mode, "notify");
        assert!(notify_mode.check_updates_on_startup);
    }

    #[test]
    fn format_tray_tooltip_matches_selected_click_action() {
        let mut s = AppSettings::default();
        assert_eq!(
            format_tray_tooltip(&s),
            "ScrollForge (Click for menu, F9 / F8 to capture)"
        );
        s.tray_click_action = "capture".to_string();
        assert_eq!(
            format_tray_tooltip(&s),
            "ScrollForge (Left-click or F9 / F8 to capture)"
        );
        s.tray_click_action = "studio".to_string();
        assert_eq!(
            format_tray_tooltip(&s),
            "ScrollForge (Click for Studio, F9 / F8 to capture)"
        );
        s.replace_win_shift_s = true;
        assert_eq!(
            format_tray_tooltip(&s),
            "ScrollForge (Click for Studio, F9 / Win+Shift+S to capture)"
        );
    }

    #[test]
    fn parse_hotkey_spec_validates_and_canonicalizes() {
        let f9 = parse_hotkey_spec("f9").expect("F9 valid");
        assert_eq!(f9.canonical, "F9");
        assert_eq!(f9.vk, 0x78);

        let combo = parse_hotkey_spec("shift+alt+ctrl+s").expect("combo valid");
        assert_eq!(combo.canonical, "Ctrl+Alt+Shift+S");
        assert_eq!(
            combo.modifiers,
            HOTKEY_MOD_CONTROL | HOTKEY_MOD_ALT | HOTKEY_MOD_SHIFT
        );
        assert_eq!(combo.vk, u32::from(b'S'));

        let prt = parse_hotkey_spec("Ctrl+PrintScreen").expect("PrintScreen valid");
        assert_eq!(prt.canonical, "Ctrl+PrintScreen");

        assert!(parse_hotkey_spec("F10").is_err(), "F10 reserved");
        assert!(parse_hotkey_spec("Ctrl+Escape").is_err(), "Esc reserved");
        assert!(parse_hotkey_spec("K").is_err(), "letter alone rejected");
        assert!(parse_hotkey_spec("Shift+K").is_err(), "shift+letter alone rejected");
        assert!(parse_hotkey_spec("Ctrl+").is_err(), "trailing plus rejected");
    }

    #[test]
    fn default_settings_use_f9_scroll_f8_snap_and_quick_ocr_defaults() {
        let s = AppSettings::default();
        assert_eq!(s.capture_hotkey, "F9");
        assert_eq!(s.capture_hotkey_alt, "F8");
        assert_eq!(s.ocr_hotkey, "Ctrl+Alt+O");
        assert!(!s.replace_win_shift_s);
        assert!(!s.replace_print_screen);
        assert_eq!(s.snap_after_capture, "studio");
    }

    #[test]
    fn settings_normalization_deduplicates_all_three_hotkeys_and_clamps_snap_action() {
        let dup = AppSettings {
            capture_hotkey: "F9".to_string(),
            capture_hotkey_alt: "F8".to_string(),
            ocr_hotkey: "F8".to_string(),
            snap_after_capture: "invalid_mode".to_string(),
            replace_win_shift_s: true,
            replace_print_screen: true,
            ..AppSettings::default()
        }
        .normalized();
        assert_eq!(dup.capture_hotkey, "F9");
        assert_eq!(dup.capture_hotkey_alt, "F8");
        assert_eq!(dup.ocr_hotkey, "");
        assert_eq!(dup.snap_after_capture, "studio");
        assert!(dup.replace_win_shift_s);
        assert!(dup.replace_print_screen);

        let quick = AppSettings {
            snap_after_capture: "quick_copy".to_string(),
            ..AppSettings::default()
        }
        .normalized();
        assert_eq!(quick.snap_after_capture, "quick_copy");
    }
}
