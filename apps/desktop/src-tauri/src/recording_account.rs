use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use sha2::{Digest, Sha256};

const CHANGED: &str = "Your account changed. Reopen Saved locally before continuing.";
const DIFFERENT: &str = "Sign in to the account that recorded this audio.";

pub(super) struct RecordingAccount {
    api: String,
    user: String,
}

impl RecordingAccount {
    pub(super) fn from_session(session: &DesktopSession) -> Self {
        Self {
            api: session.api_base_url.clone(),
            user: session.user.id.clone(),
        }
    }

    pub(super) fn for_view(state: &AppState, api: &str, user: &str) -> Result<Self, String> {
        let session = state.session.lock().map_err(lock_error)?;
        let account = Self::from_session(
            session
                .as_ref()
                .ok_or("Sign in to see your saved recordings.")?,
        );
        account.check_view(&normalize_api_base_url(api)?, user)?;
        Ok(account)
    }

    pub(super) fn check_view(&self, api: &str, user: &str) -> Result<(), String> {
        if self.api != api || self.user != user {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    // Per-recording marker for accidental account switches, not encryption of local files.
    pub(super) fn marker(&self, recording_id: &str) -> String {
        let key = format!(
            "chronote-recording\0{recording_id}\0{}\0{}",
            self.api, self.user
        );
        URL_SAFE_NO_PAD.encode(Sha256::digest(key))
    }

    pub(super) fn check(&self, manifest: &RetainedRecordingManifest) -> Result<(), String> {
        if let Some(marker) = &manifest.account_marker {
            if marker != &self.marker(&manifest.recording_id) {
                return Err(DIFFERENT.into());
            }
        }
        Ok(())
    }

    pub(super) fn check_retry(
        &self,
        manifest: &RetainedRecordingManifest,
        confirmed: bool,
    ) -> Result<(), String> {
        self.check(manifest)?;
        if manifest.account_marker.is_none() && !confirmed {
            return Err("Confirm which account should receive this older recording.".into());
        }
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn fixture() -> Self {
        Self {
            api: "https://local.invalid".into(),
            user: "sample-user".into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_recordings_match_the_original_service_and_account_only() {
        let original = RecordingAccount::fixture();
        let mut saved = create_active_recording_manifest("first", &now_iso(), None, vec![], &[]);
        saved.account_marker = Some(original.marker(&saved.recording_id));
        let stored = serde_json::to_string(&saved).unwrap();
        assert!(!stored.contains(&original.user));
        assert!(!stored.contains(&original.api));
        assert_ne!(original.marker("first"), original.marker("second"));
        let reloaded = serde_json::from_str(&stored).unwrap();
        original.check_retry(&reloaded, false).unwrap();
        let mut changed = RecordingAccount::fixture();
        changed.user = "other-user".into();
        assert!(changed.check_retry(&reloaded, true).is_err());
        assert!(changed.check_view(&original.api, &original.user).is_err());
        let mut elsewhere = RecordingAccount::fixture();
        elsewhere.api = "https://elsewhere.invalid".into();
        assert!(elsewhere.check_retry(&reloaded, true).is_err());
        assert!(elsewhere.check_view(&original.api, &original.user).is_err());
    }

    #[test]
    fn older_recordings_require_confirmation_on_every_retry() {
        let account = RecordingAccount::fixture();
        let saved = create_active_recording_manifest("old", &now_iso(), None, vec![], &[]);
        let stored = serde_json::to_string(&saved).unwrap();
        assert!(!stored.contains("accountMarker"));
        let older = serde_json::from_str(&stored).unwrap();
        assert!(account.check_retry(&older, false).is_err());
        account.check_retry(&older, true).unwrap();
        assert!(account.check_retry(&older, false).is_err());
    }
}
