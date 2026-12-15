use super::{
    lock_error, write_retained_recording_manifest_file, AppState, RetainedRecordingManifest,
    SharedRecordingManifest,
};
use serde::Serialize;
use std::path::Path;
use tauri::State;

#[derive(Serialize)]
pub struct RecordingDetails {
    pub title: Option<String>,
    pub tags: Vec<String>,
}

impl From<&RetainedRecordingManifest> for RecordingDetails {
    fn from(manifest: &RetainedRecordingManifest) -> Self {
        Self {
            title: manifest.title.clone(),
            tags: manifest.tags.clone(),
        }
    }
}

impl RecordingDetails {
    pub fn new(title: Option<String>, tags: Vec<String>) -> Result<Self, String> {
        let title = title
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let tags: Vec<_> = tags
            .into_iter()
            .map(|tag| tag.trim().to_string())
            .filter(|tag| !tag.is_empty())
            .collect();
        if tags.len() > 20 {
            return Err("Use up to 20 tags.".into());
        }
        if title
            .as_ref()
            .is_some_and(|value| value.encode_utf16().count() > 100)
            || tags.iter().any(|tag| tag.encode_utf16().count() > 50)
        {
            return Err("Use a title up to 100 characters and tags up to 50 characters.".into());
        }
        Ok(Self { title, tags })
    }

    pub(super) fn save(
        &self,
        directory: &Path,
        manifest: &SharedRecordingManifest,
        started_at: &str,
    ) -> Result<(), String> {
        let mut current = manifest.lock().map_err(lock_error)?;
        if current.started_at != started_at {
            return Err("This recording has ended.".into());
        }
        // A failed save must leave the last confirmed details in memory for Stop.
        let next = RetainedRecordingManifest {
            title: self.title.clone(),
            tags: self.tags.clone(),
            ..current.clone()
        };
        write_retained_recording_manifest_file(directory, &next)
            .map_err(|_| "Couldn’t save recording details on this computer.")?;
        *current = next;
        Ok(())
    }
}

#[tauri::command]
pub async fn save_recording_details(
    started_at: String,
    title: Option<String>,
    tags: Vec<String>,
    state: State<'_, AppState>,
) -> Result<RecordingDetails, String> {
    let details = RecordingDetails::new(title, tags)?;
    let _work = state.reserve_recording_work()?;
    let (directory, manifest) = {
        let recording = state.recording.lock().map_err(lock_error)?;
        let active = recording.as_ref().ok_or("This recording has ended.")?;
        (active.directory.clone(), active.manifest.clone())
    };
    details.save(&directory, &manifest, &started_at)?;
    Ok(details)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recording_and_file_details_use_the_same_utf16_limits_as_the_form() {
        let max = "🎧".repeat(50);
        let details =
            RecordingDetails::new(Some(format!(" {max} ")), vec![" ".into(), " audio ".into()])
                .unwrap();
        assert_eq!(details.title.as_deref(), Some(max.as_str()));
        assert_eq!(details.tags, ["audio"]);
        assert!(RecordingDetails::new(Some(format!("{max}x")), vec![]).is_err());
        assert!(RecordingDetails::new(None, vec!["🎧".repeat(26)]).is_err());
        assert!(RecordingDetails::new(None, vec!["topic".into(); 21]).is_err());
        let empty = RecordingDetails::new(Some("   ".into()), vec![]).unwrap();
        assert!(empty.title.is_none());
        assert!(empty.tags.is_empty());
    }
}
