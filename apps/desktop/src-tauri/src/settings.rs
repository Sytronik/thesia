use std::collections::{HashMap, HashSet};

use serde_json::json;
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

use crate::interface::UserSettingsPatch;

const OPEN_FILES_DIALOG_PATH_KEY: &str = "openFilesDialogPath";

pub(super) fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    app.store("settings.json")?;
    app.store("paths.json")?;
    log::info!(
        "settings store path: {}",
        tauri_plugin_store::resolve_store_path(app, "settings.json")
            .unwrap()
            .display()
    );
    Ok(())
}

pub(super) fn read(app: &AppHandle) -> tauri::Result<UserSettingsPatch> {
    let store = app.store("settings.json").unwrap();
    decode(store.entries())
}

fn decode(
    user_settings_entries: Vec<(String, serde_json::Value)>,
) -> tauri::Result<UserSettingsPatch> {
    let default_json = json!(UserSettingsPatch::default());
    let keys = default_json
        .as_object()
        .unwrap()
        .keys()
        .collect::<HashSet<_>>();
    let user_settings = user_settings_entries
        .into_iter()
        .filter_map(|(key, value)| {
            if keys.contains(&key) {
                Some((key, value))
            } else {
                log::warn!("Store has unexpected key: {}", key);
                None
            }
        })
        .collect::<HashMap<_, _>>();
    let user_settings: UserSettingsPatch = serde_json::from_value(json!(user_settings))?;

    Ok(user_settings)
}

pub(super) fn write(
    app: &AppHandle,
    settings: serde_json::Value,
    validate_keys: bool,
) -> tauri::Result<()> {
    let store = app.store("settings.json").unwrap();
    let previous = store.entries();
    for (key, value) in settings.as_object().unwrap() {
        if value.is_null() {
            continue;
        }
        if validate_keys && !store.has(key) {
            return Err(tauri::Error::Anyhow(anyhow::anyhow!(
                "Key {} not found in store",
                key
            )));
        }
    }
    for (key, value) in settings.as_object().unwrap() {
        if !value.is_null() {
            store.set(key, value.clone());
        }
    }
    if let Err(error) = store.save() {
        for (key, value) in previous {
            store.set(key, value);
        }
        return Err(tauri::Error::Anyhow(anyhow::anyhow!("{error}")));
    }
    Ok(())
}

pub(super) fn dialog_path(app: &AppHandle) -> String {
    if tauri::is_dev() {
        return crate::project_root()
            .join("samples")
            .to_string_lossy()
            .into_owned();
    }
    let store = app.store("paths.json").unwrap();
    if !store.has(OPEN_FILES_DIALOG_PATH_KEY) {
        let path = std::env::home_dir().unwrap_or_default();
        store.set(
            OPEN_FILES_DIALOG_PATH_KEY,
            path.to_string_lossy().into_owned(),
        );
    }
    let path = store.get(OPEN_FILES_DIALOG_PATH_KEY).unwrap();
    path.to_string()
}

pub(super) fn set_dialog_path(app: &AppHandle, path: String) {
    if tauri::is_dev() {
        return;
    }
    let store = app.store("paths.json").unwrap();
    store.set(OPEN_FILES_DIALOG_PATH_KEY, path);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_preferences_keep_the_persisted_key_names() {
        let settings = decode(vec![
            ("dBRange".into(), json!(80.0)),
            ("blend".into(), json!(0.0)),
            ("obsolete".into(), json!(42)),
        ])
        .unwrap();
        assert_eq!(
            json!(settings),
            json!({
                "dBRange": 80.0, "blend": 0.0, "specSetting": null,
                "commonNormalize": null, "commonGuardClipping": null
            })
        );
        assert_eq!(OPEN_FILES_DIALOG_PATH_KEY, "openFilesDialogPath");
    }

    #[test]
    fn malformed_known_preferences_are_errors() {
        assert!(decode(vec![("blend".into(), json!("bad"))]).is_err());
    }
}
