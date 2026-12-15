use super::*;
use futures_util::TryStreamExt;
use std::io::Seek;
use tokio::io::AsyncReadExt;
use tokio_util::io::ReaderStream;

// Keep in step with the personal upload service and the portal.
const MAX_BYTES: u64 = 500 * 1024 * 1024;
const FORMATS: &[(&str, &str)] = &[
    ("mp3", "audio/mpeg"),
    ("m4a", "audio/mp4"),
    ("wav", "audio/wav"),
    ("mp4", "video/mp4"),
    ("mov", "video/quicktime"),
    ("webm", "video/webm"),
];
const SELECT_AGAIN: &str = "Choose the original audio or video file again.";
const CHANGED: &str = "The file changed after you chose it. Choose it again before uploading.";
const UNCONFIRMED: &str =
    "The file was sent. Check the original upload again to confirm your meeting.";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FileSummary {
    id: String,
    name: String,
    size: u64,
    confirming: bool,
    title: Option<String>,
    tags: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Intent {
    upload_id: String,
    key: String,
    upload_token: String,
    upload: SignedUploadPost,
    expires_at: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Submission {
    kind: &'static str,
    upload_id: String,
    key: String,
    upload_token: String,
    #[serde(skip)]
    expires_at: u64,
    original_file_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    tags: Vec<String>,
}

// Only the native picker can construct a selection. The renderer can reference
// that selection by ID but cannot supply a path, a storage address or a token.
pub(super) struct Selection {
    summary: FileSummary,
    owner: String,
    api: String,
    handle: fs::File,
    modified: SystemTime,
    content_type: &'static str,
    submitted: Mutex<Option<Submission>>,
}

fn supported_type(name: &str, size: u64) -> Result<&'static str, String> {
    if size == 0 || size > MAX_BYTES {
        return Err("Choose a nonempty file up to 500 MB.".into());
    }
    if name.encode_utf16().count() > 255
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
    {
        return Err("Rename the file and choose it again.".into());
    }
    let extension = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    FORMATS
        .iter()
        .find(|(ext, _)| ext.eq_ignore_ascii_case(extension))
        .map(|(_, content_type)| *content_type)
        .ok_or_else(|| "Choose an MP3, M4A, WAV, MP4, MOV or WebM file.".into())
}

impl Selection {
    fn open(path: &Path, api: String, owner: String) -> Result<Self, String> {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or(SELECT_AGAIN)?;
        let handle = fs::File::open(path).map_err(|_| {
            "Could not open this file. Check that it is available on this computer."
        })?;
        let metadata = handle.metadata().map_err(|_| SELECT_AGAIN)?;
        if !metadata.is_file() {
            return Err(SELECT_AGAIN.into());
        }
        let size = metadata.len();
        let content_type = supported_type(name, size)?;
        Ok(Self {
            summary: FileSummary {
                id: Uuid::new_v4().to_string(),
                name: name.to_string(),
                size,
                confirming: false,
                title: None,
                tags: vec![],
            },
            owner,
            api,
            handle,
            modified: metadata.modified().map_err(|_| SELECT_AGAIN)?,
            content_type,
            submitted: Mutex::default(),
        })
    }

    fn matches(&self, api: &str, owner: &str, id: &str) -> bool {
        self.api == api && self.owner == owner && self.summary.id == id
    }

    fn current(&self) -> Result<FileSummary, String> {
        let mut summary = self.summary.clone();
        if let Some(receipt) = self.submitted.lock().map_err(lock_error)?.as_ref() {
            summary.confirming = true;
            summary.title = receipt.title.clone();
            summary.tags.clone_from(&receipt.tags);
        }
        Ok(summary)
    }

    fn reader(&self) -> Result<fs::File, String> {
        let mut file = self.handle.try_clone().map_err(|_| SELECT_AGAIN)?;
        let metadata = file.metadata().map_err(|_| SELECT_AGAIN)?;
        if metadata.len() != self.summary.size || metadata.modified().ok() != Some(self.modified) {
            return Err(CHANGED.into());
        }
        file.rewind().map_err(|_| SELECT_AGAIN)?;
        Ok(file)
    }
}

pub(super) fn summary(state: &AppState) -> Result<Option<FileSummary>, String> {
    state
        .media
        .lock()
        .map_err(lock_error)?
        .as_ref()
        .map(|item| item.current())
        .transpose()
}

fn pick(window: &tauri::WebviewWindow) -> Option<PathBuf> {
    #[cfg(all(debug_assertions, feature = "synthetic-audio", feature = "test-hooks"))]
    if std::env::var("CHRONOTE_DESKTOP_TEST_SESSION").as_deref() == Ok("1") {
        let path = PathBuf::from(std::env::var_os("CHRONOTE_DESKTOP_TEST_RECORDINGS_DIR")?)
            .join("synthetic-upload.wav");
        return path.is_file().then_some(path);
    }
    #[cfg(windows)]
    {
        let extensions: Vec<_> = FORMATS.iter().map(|(ext, _)| *ext).collect();
        rfd::FileDialog::new()
            .set_parent(window)
            .set_title("Choose audio or video")
            .add_filter("Audio and video", &extensions)
            .pick_file()
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        None
    }
}

fn require_idle(state: &AppState) -> Result<(), String> {
    if state.recording.lock().map_err(lock_error)?.is_some() {
        return Err("Finish recording before importing a file.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn choose_media_file(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    api_base_url: String,
    user_id: String,
) -> Result<Option<FileSummary>, String> {
    let _work = state.reserve_recording_work()?;
    require_idle(&state)?;
    let base = normalize_api_base_url(&api_base_url)?;
    let Some(item) = tauri::async_runtime::spawn_blocking(move || {
        pick(&window)
            .map(|path| Selection::open(&path, base, user_id))
            .transpose()
    })
    .await
    .map_err(|_| SELECT_AGAIN)??
    else {
        return Ok(None);
    };
    let session = state.session.lock().map_err(lock_error)?;
    if !session.as_ref().is_some_and(|s| {
        s.api_base_url == item.api
            && s.user.id == item.owner
            && s.user
                .scopes
                .iter()
                .any(|scope| scope == "personal_uploads:write")
    }) {
        return Err("Reconnect your account before choosing a file.".into());
    }
    let summary = item.summary.clone();
    *state.media.lock().map_err(lock_error)? = Some(Arc::new(item));
    Ok(Some(summary))
}

#[tauri::command]
pub fn clear_media_file(state: State<'_, AppState>, selection_id: String) -> Result<(), String> {
    let _work = state.reserve_recording_work()?;
    clear_selection(&state, &selection_id)
}

fn clear_selection(state: &AppState, id: &str) -> Result<(), String> {
    let mut selected = state.media.lock().map_err(lock_error)?;
    if selected.as_ref().is_some_and(|item| item.summary.id == id) {
        *selected = None
    }
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    selection_id: String,
    percent: u8,
}

fn file_part(app: tauri::AppHandle, item: &Selection, handle: fs::File) -> Result<Part, String> {
    let id = item.summary.id.clone();
    let total = item.summary.size;
    let mut loaded = 0;
    let mut last = 0;
    let reader = tokio::fs::File::from_std(handle).take(total);
    let stream = ReaderStream::with_capacity(reader, 128 * 1024).inspect_ok(move |chunk| {
        loaded += chunk.len() as u64;
        let percent = (loaded * 100 / total).min(100) as u8;
        if percent > last {
            last = percent;
            let _ = app.emit(
                "media-upload-progress",
                Progress {
                    selection_id: id.clone(),
                    percent,
                },
            );
        }
    });
    Part::stream_with_length(reqwest::Body::wrap_stream(stream), total)
        .file_name(item.summary.name.clone())
        .mime_str(item.content_type)
        .map_err(|_| SELECT_AGAIN.to_string())
}

async fn transfer(
    client: &reqwest::Client,
    app: tauri::AppHandle,
    access_token: &str,
    item: &Selection,
    title: Option<String>,
    tags: Vec<String>,
) -> Result<Submission, String> {
    let handle = item.reader()?;
    let request = serde_json::json!({
        "kind":"intent","contentType":item.content_type,"fileSize":item.summary.size
    });
    let grant: Intent = recording_upload::post_recording_json(
        client,
        &format!("{}/api/desktop/media", item.api),
        access_token,
        &request,
    )
    .await
    .map_err(|_| "Could not prepare this upload. Try again or use Upload media in your browser.")?;
    Uuid::parse_str(&grant.upload_id).map_err(|_| "Chronote could not start this upload.")?;
    let part = file_part(app, item, handle)?;
    recording_upload::post_file_part(
        client
            .post(&grant.upload.url)
            .timeout(Duration::from_secs(900)),
        &grant.upload,
        part,
    )
    .await?;
    let submission = Submission {
        kind: "complete",
        upload_id: grant.upload_id,
        key: grant.key,
        upload_token: grant.upload_token,
        expires_at: grant.expires_at,
        original_file_name: item.summary.name.clone(),
        title,
        tags,
    };
    *item.submitted.lock().map_err(lock_error)? = Some(submission.clone());
    Ok(submission)
}

fn check_job(expected: &str, response: UploadJobResponse) -> Result<UploadJob, String> {
    if response.job.upload_id != expected || response.job.status == "pending_upload" {
        return Err(UNCONFIRMED.into());
    }
    Ok(response.job)
}

async fn submitted_job(
    client: &reqwest::Client,
    token: &str,
    base: &str,
    submission: &Submission,
) -> Result<Option<UploadJob>, String> {
    let id = &submission.upload_id;
    let response = get_json_auth::<UploadJobResponse>(
        client,
        &format!("{base}/api/desktop/recordings/{id}"),
        token,
    )
    .await
    .map_err(|_| UNCONFIRMED)?;
    if response.job.upload_id == *id && response.job.status == "pending_upload" {
        if now_epoch_seconds() >= submission.expires_at / 1000 {
            return Err("This upload expired before processing started. Remove the selection and choose your file again.".into());
        }
        return Ok(None);
    }
    check_job(id, response).map(Some)
}

async fn confirm(
    client: &reqwest::Client,
    access_token: &str,
    base: &str,
    submission: &Submission,
    retry: bool,
) -> Result<UploadJob, String> {
    // Check the original job before retrying a confirmation that may have succeeded.
    if retry {
        if let Some(job) = submitted_job(client, access_token, base, submission).await? {
            return Ok(job);
        }
    }
    let response = recording_upload::post_recording_json::<_, UploadJobResponse>(
        client,
        &format!("{base}/api/desktop/media"),
        access_token,
        submission,
    )
    .await;
    match response {
        Ok(response) => check_job(&submission.upload_id, response),
        Err(_) => submitted_job(client, access_token, base, submission)
            .await?
            .ok_or_else(|| UNCONFIRMED.to_string()),
    }
}

async fn file_token(
    base: &str,
    user: &str,
    state: &State<'_, AppState>,
    client: &reqwest::Client,
) -> Result<String, String> {
    let session = current_session(base, state, client, Some(user))
        .await
        .map_err(|_| "Reconnect your account before uploading.")?;
    if !session
        .user
        .scopes
        .iter()
        .any(|scope| scope == "personal_uploads:write")
    {
        return Err("Reconnect your account to allow file uploads.".into());
    }
    Ok(session.access_token)
}

#[tauri::command]
pub async fn import_media_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    api_base_url: String,
    user_id: String,
    selection_id: String,
    title: Option<String>,
    tags: Vec<String>,
) -> Result<UploadResult, String> {
    let _work = state.reserve_submission().await?;
    require_idle(&state)?;
    let base = normalize_api_base_url(&api_base_url)?;
    let item = state
        .media
        .lock()
        .map_err(lock_error)?
        .clone()
        .filter(|s| s.matches(&base, &user_id, &selection_id))
        .ok_or(SELECT_AGAIN)?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(45))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Could not prepare your upload.")?;
    let token = file_token(&base, &user_id, &state, &client).await?;
    let pending = item.submitted.lock().map_err(lock_error)?.clone();
    let retry = pending.is_some();
    let submission = match pending {
        Some(receipt) => receipt,
        None => {
            let RecordingDetails { title, tags } = RecordingDetails::new(title, tags)?;
            state.remember_upload(None);
            transfer(&client, app, &token, &item, title, tags).await?
        }
    };
    let fresh = file_token(&base, &user_id, &state, &client).await?;
    let job = confirm(&client, &fresh, &base, &submission, retry).await?;
    // A stale response must not appear in another account.
    let session = state.session.lock().map_err(lock_error)?;
    if !session
        .as_ref()
        .is_some_and(|s| s.api_base_url == base && s.user.id == user_id)
    {
        return Err("Check My meetings in the original account.".into());
    }
    state.remember_upload(Some(&job));
    clear_selection(&state, &selection_id)?;
    Ok(UploadResult { job })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_types_and_sizes_match_personal_media_limits() {
        for (ext, mime) in FORMATS {
            assert_eq!(
                &supported_type(&format!("clip.{}", ext.to_uppercase()), MAX_BYTES).unwrap(),
                mime
            );
        }
        for name in [
            "clip",
            "media.zip",
            "clip.mp4.exe",
            "../clip.mov",
            r"C:\audio.mp3",
            "bad\nname.wav",
        ] {
            assert!(supported_type(name, 10).is_err());
        }
        for size in [0, MAX_BYTES + 1] {
            assert!(supported_type("clip.mp4", size).is_err());
        }
    }

    #[test]
    fn failed_upload_rewinds_the_chosen_handle_and_rejects_a_changed_source() {
        let path = std::env::temp_dir().join(format!("{}.wav", Uuid::new_v4()));
        fs::write(&path, b"first").unwrap();
        let item = Selection::open(&path, "base".into(), "owner".into()).unwrap();
        let id = &item.summary.id;
        assert!(item.matches("base", "owner", id));
        assert!(!item.matches("other", "owner", id));
        assert!(!item.matches("base", "other", id));
        assert!(!item.matches("base", "owner", "stale"));
        for _ in 0..2 {
            let mut data = Vec::new();
            item.reader().unwrap().read_to_end(&mut data).unwrap();
            assert_eq!(data, b"first");
        }
        fs::write(&path, b"changed").unwrap();
        assert_eq!(item.reader().unwrap_err(), CHANGED);
        drop(item);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn only_the_selected_file_and_public_status_reach_the_webview() {
        let path = std::env::temp_dir().join(format!("{}.wav", Uuid::new_v4()));
        fs::write(&path, b"fixture").unwrap();
        let item = Selection::open(&path, "api-origin".into(), "owner".into()).unwrap();
        let name = item.summary.name.clone();
        assert!(!item.current().unwrap().confirming);
        *item.submitted.lock().unwrap() = Some(Submission {
            kind: "complete",
            upload_id: "job".into(),
            key: "private-key".into(),
            upload_token: "private-token".into(),
            expires_at: 0,
            original_file_name: name.clone(),
            title: Some("Review".into()),
            tags: vec!["test".into()],
        });
        let state = AppState::default();
        *state.media.lock().unwrap() = Some(Arc::new(item));
        clear_selection(&state, "stale").unwrap();
        let visible = summary(&state).unwrap().unwrap();
        assert_eq!(
            serde_json::to_value(&visible).unwrap(),
            serde_json::json!({
                "id":visible.id,"name":name,"size":7,"confirming":true,"title":"Review","tags":["test"]
            })
        );
        clear_selection(&state, &visible.id).unwrap();
        assert!(summary(&state).unwrap().is_none());
        assert_eq!(fs::read(&path).unwrap(), b"fixture");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn rejected_or_unconfirmed_submissions_never_become_receipts() {
        let job = |id: &str, status: &str| {
            serde_json::from_value::<UploadJobResponse>(
                serde_json::json!({"job":{"uploadId":id,"status":status}}),
            )
            .unwrap()
        };
        assert!(check_job("one", job("two", "complete")).is_err());
        assert!(check_job("one", job("one", "pending_upload")).is_err());
        for status in ["queued", "processing", "paused", "failed", "complete"] {
            assert_eq!(check_job("one", job("one", status)).unwrap().status, status);
        }
    }
}
