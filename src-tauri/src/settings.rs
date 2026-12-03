use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

fn default_auto_scroll_speed() -> String {
    "normal".to_string()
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
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            default_export_dir: None,
            stitch_min_confidence: 0.78,
            auto_scroll_speed: default_auto_scroll_speed(),
            launch_on_startup: false,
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
        self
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
        let _ = fs::remove_file(&path);

        let bad_speed = AppSettings {
            auto_scroll_speed: "turbo".to_string(),
            ..AppSettings::default()
        }
        .normalized();
        assert_eq!(bad_speed.auto_scroll_speed, "normal");
    }
}
