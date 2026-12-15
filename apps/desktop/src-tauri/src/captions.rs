//! Temporary local captions. Independent of the manifest and the upload worker.
mod buffer;
#[cfg(windows)]
mod speech;

use super::{lock_error, AppState};
use buffer::Output;
pub(crate) use buffer::Tap;
use serde::Serialize;
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};
use tauri::State;

const RESTORE_TURNS: usize = 180;
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Turn {
    id: String,
    speaker: &'static str,
    text: String,
    time: String,
    offset_seconds: f64,
    #[serde(rename = "type")]
    kind: &'static str,
}

#[derive(Default)]
struct Lines {
    revision: u64,
    events: VecDeque<Turn>,
}

impl Lines {
    fn add(&mut self, speaker: &'static str, offset: u64, text: String) {
        self.revision += 1;
        let seconds = offset / 1000;
        if self.events.len() >= RESTORE_TURNS {
            self.events.pop_front();
        }
        self.events.push_back(Turn {
            id: format!("preview-{}", self.revision),
            speaker,
            text,
            time: if seconds >= 3600 {
                format!(
                    "{}:{:02}:{:02}",
                    seconds / 3600,
                    (seconds / 60) % 60,
                    seconds % 60
                )
            } else {
                format!("{:02}:{:02}", seconds / 60, seconds % 60)
            },
            offset_seconds: offset as f64 / 1000.0,
            kind: "voice",
        });
    }
}

#[derive(Default)]
struct Session {
    cancelled: AtomicBool,
    unavailable: AtomicBool,
    ready: AtomicUsize,
    missed: AtomicBool,
    lines: Mutex<Lines>,
}

impl Session {
    fn active(&self) -> bool {
        !self.cancelled.load(Ordering::Acquire) && !self.unavailable.load(Ordering::Acquire)
    }
    fn status(&self) -> &'static str {
        if self.unavailable.load(Ordering::Acquire) {
            "unavailable"
        } else if self.ready.load(Ordering::Acquire) < 2 {
            "starting"
        } else if self.missed.load(Ordering::Acquire) {
            "partial"
        } else {
            "live"
        }
    }
    fn fail(&self) {
        self.unavailable.store(true, Ordering::Release);
    }
}

#[derive(Serialize)]
pub(super) struct Snapshot {
    status: &'static str,
    revision: u64,
    events: Vec<Turn>,
}

pub(super) struct Controller {
    start: Instant,
    mic: Output,
    system: Output,
    current: Option<Arc<Session>>,
}
impl Controller {
    pub(super) fn new() -> Self {
        Self {
            start: Instant::now(),
            mic: Output::default(),
            system: Output::default(),
            current: None,
        }
    }
    pub(super) fn mic(&self) -> Tap {
        self.mic.tap(self.start)
    }
    pub(super) fn system(&self) -> Tap {
        self.system.tap(self.start)
    }

    fn stop(&mut self) {
        if let Some(session) = self.current.take() {
            session.cancelled.store(true, Ordering::Release);
            self.mic.close();
            self.system.close();
        }
    }
    fn enable(&mut self) {
        if self.current.is_some() {
            return;
        }
        let session = Arc::new(Session::default());
        #[cfg(windows)]
        for (output, speaker) in [(&self.mic, "Me"), (&self.system, "System/Other")] {
            let rx = output.open();
            let worker = Arc::clone(&session);
            let started = std::thread::Builder::new()
                .name("chronote-local-captions".into())
                .spawn(move || {
                    if transcribe(&worker, speaker, rx).is_err() {
                        worker.fail();
                    }
                });
            if started.is_err() {
                session.fail();
                break;
            }
        }
        #[cfg(not(windows))]
        session.fail();
        self.current = Some(session);
    }
    fn snapshot(&self, after: u64) -> Result<Snapshot, String> {
        let Some(session) = self.current.as_ref() else {
            return Ok(Snapshot {
                status: "off",
                revision: 0,
                events: vec![],
            });
        };
        if !session.active() {
            self.mic.close();
            self.system.close();
        }
        let lines = session.lines.lock().map_err(lock_error)?;
        let count = lines
            .revision
            .saturating_sub(after)
            .min(RESTORE_TURNS as u64) as usize;
        let events = lines
            .events
            .iter()
            .skip(lines.events.len().saturating_sub(count))
            .cloned()
            .collect();
        Ok(Snapshot {
            status: session.status(),
            revision: lines.revision,
            events,
        })
    }
}

impl Drop for Controller {
    fn drop(&mut self) {
        self.stop();
    }
}

#[tauri::command]
pub(super) fn local_captions(
    state: State<'_, AppState>,
    started_at: String,
    enabled: Option<bool>,
    after: Option<u64>,
) -> Result<Snapshot, String> {
    let mut current = state.recording.lock().map_err(lock_error)?;
    let captions = &mut current
        .as_mut()
        .filter(|active| active.started_at == started_at)
        .ok_or("recording_ended")?
        .captions;
    match enabled {
        Some(true) => captions.enable(),
        Some(false) => captions.stop(),
        None => {}
    }
    captions.snapshot(after.unwrap_or(0))
}

#[cfg(windows)]
fn transcribe(
    session: &Session,
    speaker: &'static str,
    rx: std::sync::mpsc::Receiver<buffer::Block>,
) -> windows::core::Result<()> {
    use std::{sync::mpsc::RecvTimeoutError, time::Duration};
    let reader = speech::Recognizer::open()?;
    session.ready.fetch_add(1, Ordering::Release);
    let mut phrase = buffer::Phrase::default();
    while session.active() {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(block) => {
                let (ready, gap) = phrase.push(block);
                if gap {
                    session.missed.store(true, Ordering::Release);
                }
                if !ready {
                    continue;
                }
            }
            Err(RecvTimeoutError::Timeout) if !phrase.samples.is_empty() => {}
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        }
        if !session.active() {
            break;
        }
        let text = reader.transcribe(&phrase.samples, || session.active())?;
        if !text.is_empty() && session.active() {
            let Ok(mut lines) = session.lines.lock() else {
                session.fail();
                break;
            };
            lines.add(speaker, phrase.offset, text);
        }
        phrase = buffer::Phrase::default();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_preview_is_off_by_default_and_never_survives_stop() {
        let mut controller = Controller::new();
        assert_eq!(controller.snapshot(0).unwrap().status, "off");
        let session = Arc::new(Session::default());
        session
            .lines
            .lock()
            .unwrap()
            .add("Me", 15420, "Temporary words".into());
        controller.current = Some(session.clone());
        let restored = controller.snapshot(0).unwrap();
        assert_eq!(restored.status, "starting");
        assert_eq!(restored.events[0].time, "00:15");
        assert_eq!(restored.events[0].offset_seconds, 15.42);
        assert!(controller
            .snapshot(restored.revision)
            .unwrap()
            .events
            .is_empty());
        session.ready.store(2, Ordering::Release);
        assert_eq!(session.status(), "live");
        session.missed.store(true, Ordering::Release);
        assert_eq!(session.status(), "partial");
        session.fail();
        assert_eq!(session.status(), "unavailable");
        controller.stop();
        assert!(!session.active());
        assert!(controller.snapshot(0).unwrap().events.is_empty());
    }

    #[test]
    fn the_reload_buffer_only_keeps_a_bounded_tail_of_recent_captions() {
        let mut controller = Controller::new();
        let session = Arc::new(Session::default());
        for n in 0..RESTORE_TURNS + 10 {
            session
                .lines
                .lock()
                .unwrap()
                .add("System/Other", n as u64 * 1000, "Test".into());
        }
        controller.current = Some(session);
        let restored = controller.snapshot(0).unwrap();
        assert_eq!(restored.events.len(), RESTORE_TURNS);
        assert_eq!(restored.events[0].id, "preview-11");
        assert_eq!(
            controller
                .snapshot(restored.revision - 1)
                .unwrap()
                .events
                .len(),
            1
        );
    }
}
