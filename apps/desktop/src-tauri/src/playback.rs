use super::{current_session, lock_error, normalize_api_base_url, AppState, DesktopSession};
use http_range_header::parse_range_header_with_max_ranges;
use reqwest::{redirect, Client};
use serde::{Deserialize, Serialize};
use std::{
    num::NonZeroUsize,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{
    http::{header, Method, Request, Response, StatusCode},
    Manager, State,
};
use tokio::sync::{Mutex, Semaphore};
use url::Url;
use uuid::Uuid;

const MAX_CHUNK: u64 = 1024 * 1024;
const CHECK_ACCESS_AFTER: Duration = Duration::from_secs(90);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(25);
const UNAVAILABLE: &str = "audio_unavailable";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Meeting {
    server_id: String,
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AudioResponse {
    audio_url: String,
    audio_start_offset_seconds: f64,
    content_length: u64,
}

struct Grant {
    url: Url,
    checked: Instant,
    size: u64,
    offset: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    id: String,
    audio_start_offset_seconds: f64,
}

pub struct Stream {
    id: String,
    user: String,
    base: String,
    meeting: Meeting,
    client: Client,
    grant: Mutex<Option<Grant>>,
    requests: Semaphore,
}

pub fn allowed(session: &DesktopSession) -> bool {
    ["meetings:read", "audio:read"]
        .iter()
        .all(|required| session.user.scopes.iter().any(|scope| scope == *required))
}

fn storage_url(base: &str, value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return None;
    }
    #[cfg(all(debug_assertions, feature = "test-hooks", feature = "synthetic-audio"))]
    if url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.origin().ascii_serialization() == base
    {
        return Some(url);
    }
    let _ = base;
    let host = url.host_str()?.strip_suffix(".amazonaws.com")?;
    if url.scheme() != "https" || url.port().is_some() || !host.split('.').any(|part| part == "s3")
    {
        return None;
    }
    Some(url)
}

impl Stream {
    fn current(&self, state: &AppState) -> bool {
        state
            .playback
            .lock()
            .is_ok_and(|active| active.as_ref().is_some_and(|stream| stream.id == self.id))
    }

    // The access token and the signed object URL never cross into the webview.
    async fn authorize(&self, state: &State<'_, AppState>) -> Result<Grant, String> {
        let session = current_session(&self.base, state, &self.client, Some(&self.user))
            .await
            .map_err(|_| UNAVAILABLE)?;
        if !allowed(&session) || !self.current(state) {
            return Err(UNAVAILABLE.into());
        }
        let response = self
            .client
            .post(format!("{}/api/desktop/audio", self.base))
            .bearer_auth(session.access_token)
            .json(&self.meeting)
            .send()
            .await
            .map_err(|_| UNAVAILABLE)?;
        if matches!(
            response.status(),
            StatusCode::NOT_FOUND | StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED
        ) {
            return Err("audio_denied".into());
        }
        if !response.status().is_success() {
            return Err(UNAVAILABLE.into());
        }
        let body: AudioResponse = response.json().await.map_err(|_| UNAVAILABLE)?;
        let url = storage_url(&self.base, &body.audio_url).ok_or(UNAVAILABLE)?;
        if body.content_length == 0 || body.audio_start_offset_seconds < 0.0 || !self.current(state)
        {
            return Err(UNAVAILABLE.into());
        }
        Ok(Grant {
            url,
            checked: Instant::now(),
            size: body.content_length,
            offset: body.audio_start_offset_seconds,
        })
    }

    async fn location(&self, state: &State<'_, AppState>) -> Result<(Url, u64, f64), String> {
        let mut grant = self.grant.lock().await;
        if grant
            .as_ref()
            .is_none_or(|g| g.checked.elapsed() >= CHECK_ACCESS_AFTER)
        {
            let refreshed = self.authorize(state).await?;
            if let Some(old) = grant.as_ref() {
                if old.size != refreshed.size
                    || old.url.path() != refreshed.url.path()
                    || old.offset != refreshed.offset
                {
                    return Err(UNAVAILABLE.into());
                }
            }
            *grant = Some(refreshed);
        }
        let current = grant.as_ref().ok_or(UNAVAILABLE)?;
        Ok((current.url.clone(), current.size, current.offset))
    }
}

fn claim(state: &AppState, stream: &Arc<Stream>) -> Result<(), String> {
    let recording = state.recording.lock().map_err(lock_error)?;
    if recording.is_some() {
        return Err("recording_active".into());
    }
    let session = state.session.lock().map_err(lock_error)?;
    if !session
        .as_ref()
        .is_some_and(|s| allowed(s) && s.user.id == stream.user && s.api_base_url == stream.base)
    {
        return Err("audio_denied".into());
    }
    *state.playback.lock().map_err(lock_error)? = Some(stream.clone());
    Ok(())
}

fn release(state: &AppState, id: &str) {
    if let Ok(mut slot) = state.playback.lock() {
        if slot.as_ref().is_some_and(|stream| stream.id == id) {
            *slot = None;
        }
    }
}

#[tauri::command]
pub async fn open_recording_audio(
    api_base_url: String,
    user_id: String,
    meeting: Meeting,
    state: State<'_, AppState>,
) -> Result<Source, String> {
    let stream = Arc::new(Stream {
        id: Uuid::new_v4().to_string(),
        base: normalize_api_base_url(&api_base_url)?,
        user: user_id,
        meeting,
        client: Client::builder()
            .redirect(redirect::Policy::none())
            .timeout(REQUEST_TIMEOUT)
            .build()
            .map_err(|_| UNAVAILABLE)?,
        grant: Mutex::new(None),
        requests: Semaphore::new(4),
    });
    claim(&state, &stream)?;
    let result = tokio::time::timeout(REQUEST_TIMEOUT, stream.location(&state))
        .await
        .unwrap_or_else(|_| Err(UNAVAILABLE.into()));
    match result {
        Ok((_, _, offset)) if stream.current(&state) => Ok(Source {
            id: stream.id.clone(),
            audio_start_offset_seconds: offset,
        }),
        error => {
            release(&state, &stream.id);
            Err(error.err().unwrap_or_else(|| UNAVAILABLE.into()))
        }
    }
}

#[tauri::command]
pub fn close_recording_audio(id: String, state: State<'_, AppState>) {
    release(&state, &id);
}

#[derive(Debug, PartialEq)]
struct Chunk {
    start: u64,
    end: u64,
    total: u64,
}

impl Chunk {
    fn from_header(input: &str, total: u64) -> Option<Self> {
        let ranges = parse_range_header_with_max_ranges(input, NonZeroUsize::MIN)
            .ok()?
            .validate(total)
            .ok()?;
        let (start, last) = ranges.into_iter().next()?.into_inner();
        Some(Self {
            start,
            end: last.min(start.saturating_add(MAX_CHUNK - 1)),
            total,
        })
    }
    fn content_range(&self) -> String {
        format!("bytes {}-{}/{}", self.start, self.end, self.total)
    }
    fn size(&self) -> u64 {
        self.end - self.start + 1
    }

    async fn download(&self, client: &Client, url: Url) -> Option<Vec<u8>> {
        let response = client
            .get(url)
            .header(header::RANGE, format!("bytes={}-{}", self.start, self.end))
            .send()
            .await
            .ok()?;
        if response.status() != StatusCode::PARTIAL_CONTENT
            || response.content_length() != Some(self.size())
            || response
                .headers()
                .get(header::CONTENT_RANGE)?
                .to_str()
                .ok()?
                != self.content_range()
        {
            return None;
        }
        let bytes = response.bytes().await.ok()?;
        (bytes.len() as u64 == self.size()).then(|| bytes.to_vec())
    }
}

fn response(status: StatusCode) -> tauri::http::response::Builder {
    Response::builder()
        .status(status)
        .header(
            header::CACHE_CONTROL,
            "max-age=0, private, no-cache, no-store, must-revalidate",
        )
        .header("X-Content-Type-Options", "nosniff")
}

fn rejected(status: StatusCode) -> Response<Vec<u8>> {
    response(status).body(Vec::new()).unwrap()
}

async fn serve(state: State<'_, AppState>, request: Request<Vec<u8>>) -> Option<Response<Vec<u8>>> {
    if request.method() != Method::GET || request.uri().query().is_some() {
        return None;
    }
    let id = request.uri().path().strip_prefix('/')?;
    let stream = state
        .playback
        .lock()
        .ok()?
        .as_ref()
        .filter(|s| s.id == id)?
        .clone();
    let _permit = stream.requests.try_acquire().ok()?;
    let (url, size, _) = stream.location(&state).await.ok()?;
    let raw = match request.headers().get(header::RANGE) {
        Some(range) => range.to_str().ok()?,
        None => "bytes=0-",
    };
    let Some(chunk) = Chunk::from_header(raw, size) else {
        return response(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{size}"))
            .body(Vec::new())
            .ok();
    };
    let bytes = chunk.download(&stream.client, url).await?;
    if !stream.current(&state) {
        return None;
    }
    response(StatusCode::PARTIAL_CONTENT)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_RANGE, chunk.content_range())
        .header(header::CONTENT_LENGTH, chunk.size())
        .header(header::CONTENT_TYPE, "audio/mpeg")
        .body(bytes)
        .ok()
}

pub fn handle(
    context: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    if context.webview_label() != "main" {
        responder.respond(rejected(StatusCode::NOT_FOUND));
        return;
    }
    let app = context.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let result =
            tokio::time::timeout(REQUEST_TIMEOUT, serve(app.state::<AppState>(), request)).await;
        let reply = match result {
            Ok(Some(bytes)) => bytes,
            Ok(None) => rejected(StatusCode::NOT_FOUND),
            Err(_) => rejected(StatusCode::GATEWAY_TIMEOUT),
        };
        responder.respond(reply);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(scopes: &str) -> DesktopSession {
        DesktopSession {
            api_base_url: "https://api.invalid".into(),
            access_token: String::new(),
            refresh_token: String::new(),
            expires_at: 0,
            user: super::super::DesktopUser {
                id: "owner".into(),
                username: "Example".into(),
                avatar: None,
                scopes: scopes.split_whitespace().map(String::from).collect(),
            },
        }
    }

    fn consent(user: &str, permission: &str) -> super::super::studio::Consent {
        serde_json::from_value(serde_json::json!({"userId":user,"permission":permission})).unwrap()
    }

    #[test]
    fn edits_require_separate_approval_and_preserve_existing_permissions() {
        let before = session("profile:read meetings:read audio:read");
        let approved = session("meetings:read audio:read personal_meetings:write profile:read");
        let request = consent("owner", "edit");
        assert_eq!(
            request
                .scopes(Some(&before), "https://api.invalid")
                .unwrap(),
            "profile:read meetings:read audio:read personal_meetings:write"
        );
        assert!(request.verify(Some(&before), &approved).is_ok());
        assert!(request.verify(Some(&before), &before).is_err());
        assert!(request.verify(None, &approved).is_err());
        assert!(request
            .verify(
                Some(&before),
                &session("profile:read meetings:read personal_meetings:write")
            )
            .is_err());
        assert!(consent("other", "edit")
            .verify(Some(&before), &approved)
            .is_err());
        assert!(!super::super::DESKTOP_SCOPES.contains("personal_meetings:write"));
    }

    #[test]
    fn consent_only_adds_playback_to_the_current_account() {
        let session = session("profile:read meetings:read");
        let ask = |base: &str, user: &str| consent(user, "playback").scopes(Some(&session), base);
        assert_eq!(
            ask("https://api.invalid", "owner").unwrap(),
            "profile:read meetings:read audio:read"
        );
        assert!(ask("https://api.invalid", "other").is_err());
        assert!(ask("https://other.invalid", "owner").is_err());
        assert!(!allowed(&session));
        assert!(!super::super::DESKTOP_SCOPES.contains("audio:read"));
    }

    #[test]
    fn only_storage_https_urls_are_valid_in_a_normal_build() {
        let parse = |url| storage_url("https://api.invalid", url);
        assert!(parse("https://example.s3.us-east-1.amazonaws.com/track.mp3?x=y").is_some());
        assert!(parse("https://s3.amazonaws.com/example/track.mp3").is_some());
        for invalid in [
            "https://somewhere.invalid/t",
            "http://example.s3.amazonaws.com/t",
            "https://example.s3.amazonaws.com.invalid/t",
            "https://example.s3.amazonaws.com:1234/t",
            "https://user@example.s3.amazonaws.com/t",
            "http://127.0.0.1/t",
            "file:///t",
            "https://example.amazonaws.com/t",
        ] {
            assert!(parse(invalid).is_none());
        }
    }

    #[test]
    fn valid_ranges_have_inclusive_bounds_and_a_fixed_memory_ceiling() {
        let all = Chunk::from_header("bytes=0-", 123).unwrap();
        assert_eq!(all.content_range(), "bytes 0-122/123");
        assert_eq!(all.size(), 123);
        assert_eq!(
            Chunk::from_header("bytes=900-", 8 * MAX_CHUNK)
                .unwrap()
                .size(),
            MAX_CHUNK
        );
        assert_eq!(Chunk::from_header("bytes=-12", 100).unwrap().start, 88);
        assert_eq!(Chunk::from_header("bytes=1-1", 100).unwrap().size(), 1);
        assert_eq!(Chunk::from_header("bytes=98-101", 100).unwrap().end, 99);
        for invalid in [
            "items=0-1",
            "bytes=50-1",
            "bytes=100-",
            "bytes=0-1,4-6",
            "bytes=-",
            "",
        ] {
            assert!(Chunk::from_header(invalid, 100).is_none());
        }
        assert!(Chunk::from_header("bytes=0-", 0).is_none());
    }

    #[test]
    fn stale_audio_close_cannot_clear_another_meeting_and_sign_out_revokes_the_stream() {
        let state = AppState::default();
        let api = "https://api.invalid";
        let stream = Arc::new(Stream {
            id: "active".into(),
            base: api.into(),
            user: "owner".into(),
            meeting: Meeting {
                id: "meeting".into(),
                server_id: "server".into(),
            },
            client: Client::new(),
            grant: Mutex::new(None),
            requests: Semaphore::new(1),
        });
        assert!(claim(&state, &stream).is_err());
        super::super::set_cached_session(&state, Some(session("meetings:read"))).unwrap();
        assert!(claim(&state, &stream).is_err());
        super::super::set_cached_session(&state, Some(session("meetings:read audio:read")))
            .unwrap();
        claim(&state, &stream).unwrap();
        release(&state, "older");
        assert!(stream.current(&state));
        super::super::set_cached_session(&state, None).unwrap();
        assert!(!stream.current(&state));
    }
}
