//! interfaces to communicate with JS world

use std::{sync::LazyLock, thread};

use crossbeam_channel::{Sender, unbounded};
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

use crate::player::{PLAY_BIG_JUMP_SEC, PLAY_JUMP_SEC};
use thesia_core::{AnalysisPatch, AnalysisSettings};

static WRITE_LOCK_WORKER: LazyLock<WriteLockWorker> = LazyLock::new(WriteLockWorker::new);

type WriteLockJob = Box<dyn FnOnce() + Send + 'static>;

struct WriteLockWorker {
    sender: Sender<WriteLockJob>,
}

impl WriteLockWorker {
    fn new() -> Self {
        let (sender, receiver) = unbounded::<WriteLockJob>();
        thread::Builder::new()
            .name("write-lock-worker".into())
            .spawn(move || {
                while let Ok(job) = receiver.recv() {
                    job();
                }
                log::error!("write lock worker channel closed; exiting thread");
            })
            .expect("Failed to spawn write lock worker");
        Self { sender }
    }

    fn spawn<F>(&self, job: F)
    where
        F: FnOnce() + Send + 'static,
    {
        if let Err(err) = self.sender.send(Box::new(job)) {
            log::error!("Failed to submit write lock job: {err}");
        }
    }
}

pub fn spawn_write_lock_task<F, R>(f: F) -> impl std::future::Future<Output = R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    let (tx, rx) = oneshot::channel();
    WRITE_LOCK_WORKER.spawn(move || {
        let result = f();
        let _ = tx.send(result);
    });
    async move { rx.await.expect("write lock worker terminated unexpectedly") }
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UserSettingsPatch {
    #[serde(flatten)]
    pub analysis: AnalysisPatch,
    pub blend: Option<f64>,
    #[serde(rename = "controlsVisible")]
    pub controls_visible: Option<bool>,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct UserSettings {
    #[serde(flatten)]
    pub analysis: AnalysisSettings,
    pub blend: f64,
    #[serde(rename = "controlsVisible")]
    pub controls_visible: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub struct BackendConstants {
    pub play_jump_sec: f64,
    pub play_big_jump_sec: f64,
}

impl Default for BackendConstants {
    fn default() -> Self {
        Self {
            play_jump_sec: PLAY_JUMP_SEC,
            play_big_jump_sec: PLAY_BIG_JUMP_SEC,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConstsAndUserSettings {
    pub constants: BackendConstants,
    pub user_settings: UserSettings,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn settings_requests_reject_unknown_keys_before_merging() {
        let parse = serde_json::from_value::<UserSettingsPatch>;
        assert!(parse(serde_json::json!({"blend": 0.2, "dBRange": 80})).is_ok());
        assert!(parse(serde_json::json!({"blend": 0.2, "dbRange": 80})).is_err());
        assert!(parse(serde_json::json!({"specSetting": {"unknown": 1}})).is_err());
    }

    #[test]
    fn queued_track_edits_run_in_submission_order() {
        let session = std::sync::Arc::new(thesia_core::MultiTrackSession::new());
        let writer = session.clone();
        let import = spawn_write_lock_task(move || {
            writer.import_tracks(vec![thesia_core::TrackInput {
                path: "../../../samples/1kHz_100samples_sr8kHz.wav".into(),
            }])
        });
        let remove = spawn_write_lock_task(move || session.remove_tracks(&[0]));
        assert_eq!(tauri::async_runtime::block_on(remove).removed_ids, [0]);
        assert_eq!(tauri::async_runtime::block_on(import).added.len(), 1);
    }
}
