use super::{lock_error, normalize_api_base_url, AppState};
use serde::Deserialize;
use std::{
    io::{self, Write},
    path::{Path, PathBuf},
};
use tauri::State;
use tempfile::NamedTempFile;

const UNSAVED: &str = "Could not save this copy. Try another folder.";
const EXISTS: &str = "That file already exists. Choose a different name.";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CopyFormat {
    Markdown,
    Text,
    Json,
    #[serde(rename = "ask-text")]
    AskText,
    #[serde(rename = "ask-json")]
    AskJson,
}

impl CopyFormat {
    fn file_type(self) -> (&'static str, &'static str) {
        match self {
            Self::Markdown => ("Markdown notes", "md"),
            Self::Text => ("Plain text transcript", "txt"),
            Self::Json => ("JSON meeting", "json"),
            Self::AskText => ("Plain text chat", "txt"),
            Self::AskJson => ("JSON chat", "json"),
        }
    }
    fn is_chat(self) -> bool {
        matches!(self, Self::AskText | Self::AskJson)
    }
    fn allowed(self, scopes: &[String]) -> bool {
        let has = |scope: &str| scopes.iter().any(|value| value == scope);
        has("meetings:read") && (!self.is_chat() || has("ask:write"))
    }
    fn suggestion(self, title: &str) -> String {
        let name: String = title
            .chars()
            .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '_' | '-'))
            .take(80)
            .collect();
        let label = name.trim();
        let (_, extension) = self.file_type();
        if label.is_empty() {
            format!("Chronote.{extension}")
        } else {
            format!("Chronote - {label}.{extension}")
        }
    }
}

fn destination(window: &tauri::WebviewWindow, format: CopyFormat, title: &str) -> Option<PathBuf> {
    let name = format.suggestion(title);
    #[cfg(all(debug_assertions, feature = "synthetic-audio", feature = "test-hooks"))]
    if std::env::var("CHRONOTE_DESKTOP_TEST_SESSION").as_deref() == Ok("1") {
        let folder = PathBuf::from(std::env::var_os("CHRONOTE_DESKTOP_TEST_RECORDINGS_DIR")?);
        return Some(folder.join(name));
    }
    #[cfg(windows)]
    {
        let (label, extension) = format.file_type();
        rfd::FileDialog::new()
            .set_parent(window)
            .set_title(if format.is_chat() {
                "Save a conversation copy"
            } else {
                "Save a meeting copy"
            })
            .set_file_name(name)
            .add_filter(label, &[extension])
            .save_file()
    }
    #[cfg(not(windows))]
    {
        let _ = (name, window);
        None
    }
}

fn save(path: &Path, format: CopyFormat, contents: &str) -> Result<(), String> {
    let extension = format.file_type().1;
    if !path
        .extension()
        .and_then(|name| name.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
        || !path
            .file_name()
            .is_some_and(|name| !name.to_string_lossy().contains(':'))
    {
        return Err(format!("Use a .{extension} file name."));
    }
    let directory = path.parent().ok_or(UNSAVED)?;
    let mut copy = NamedTempFile::new_in(directory).map_err(|_| UNSAVED)?;
    copy.write_all(contents.as_bytes())
        .and_then(|_| copy.as_file().sync_all())
        .map_err(|_| UNSAVED)?;
    copy.persist_noclobber(path)
        .map_err(|e| match e.error.kind() {
            io::ErrorKind::AlreadyExists => EXISTS,
            _ => UNSAVED,
        })?;
    Ok(())
}

fn check_account(
    state: &AppState,
    base: &str,
    user: &str,
    format: CopyFormat,
) -> Result<(), String> {
    if state.recording.lock().map_err(lock_error)?.is_some() {
        return Err("Finish recording before saving a copy.".into());
    }
    let current = state.session.lock().map_err(lock_error)?;
    if !current.as_ref().is_some_and(|s| {
        s.user.id == user && s.api_base_url == base && format.allowed(&s.user.scopes)
    }) {
        return Err("Reconnect your Chronote account before saving a copy.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn save_meeting_copy(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    api_base_url: String,
    user_id: String,
    title: String,
    format: CopyFormat,
    contents: String,
) -> Result<bool, String> {
    let base = normalize_api_base_url(&api_base_url)?;
    check_account(&state, &base, &user_id, format)?;
    let Some(path) =
        tauri::async_runtime::spawn_blocking(move || destination(&window, format, &title))
            .await
            .map_err(|_| UNSAVED)?
    else {
        return Ok(false);
    };
    let _work = state.reserve_recording_work()?;
    check_account(&state, &base, &user_id, format)?;
    tauri::async_runtime::spawn_blocking(move || save(&path, format, &contents))
        .await
        .map_err(|_| UNSAVED)??;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn suggestions_are_names_even_when_the_meeting_title_contains_a_path() {
        assert_eq!(
            CopyFormat::Markdown.suggestion("../..\\Présent: 🎙"),
            "Chronote - Présent.md"
        );
        assert_eq!(CopyFormat::Json.suggestion("...."), "Chronote.json");
        assert_eq!(CopyFormat::Text.suggestion("COM1"), "Chronote - COM1.txt");
        assert!(serde_json::from_str::<CopyFormat>("\"exe\"").is_err());
    }
    #[test]
    fn saves_utf8_and_never_replaces_an_existing_copy_or_leaves_a_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Meeting.TXT");
        save(&path, CopyFormat::Text, "01:45 Test ✓").unwrap();
        assert_eq!(
            save(&path, CopyFormat::Text, "replacement").unwrap_err(),
            EXISTS
        );
        assert_eq!(std::fs::read_to_string(path).unwrap(), "01:45 Test ✓");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    #[test]
    fn chat_copies_use_the_selected_extension_and_require_both_grants() {
        let meeting = String::from("meetings:read");
        let ask = String::from("ask:write");
        for (value, suffix) in [(r#""ask-text""#, "txt"), (r#""ask-json""#, "json")] {
            let format = serde_json::from_str::<CopyFormat>(value).unwrap();
            assert_eq!(
                format.suggestion("Chat"),
                format!("Chronote - Chat.{suffix}")
            );
            assert!(!format.allowed(std::slice::from_ref(&ask)));
            assert!(!format.allowed(std::slice::from_ref(&meeting)));
            assert!(format.allowed(&[meeting.clone(), ask.clone()]));
        }
        assert!(CopyFormat::Json.allowed(&[meeting]));
    }
    #[test]
    fn rejects_extensions_that_do_not_match_the_selected_format() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["meeting.md.exe", "file", "meeting.json", "meeting:other.md"] {
            assert!(save(&dir.path().join(name), CopyFormat::Markdown, "example").is_err());
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}
