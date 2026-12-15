use super::*;
use std::sync::LazyLock;

// Smoke processes never open the operator's browser or Windows sign-in store.
pub(super) fn session_entry() -> Result<&'static keyring::Entry, String> {
    static SESSION: LazyLock<keyring::Entry> = LazyLock::new(|| {
        keyring::Entry::new_with_credential(Box::new(keyring::mock::MockCredential::default()))
    });
    Ok(&SESSION)
}

fn local_authorization(url: &Url) -> Result<&str, String> {
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.path() != "/api/desktop/auth/authorize"
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("The test browser requires a local Chronote service.".into());
    }
    Ok(url.as_str())
}

pub(super) fn open_browser(app: &tauri::AppHandle, url: &Url) -> Result<(), String> {
    app.emit_to(
        "main",
        "desktop-test-open-browser",
        local_authorization(url)?,
    )
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_local_consent_page_is_forwarded_to_the_test_browser() {
        let local = Url::parse("http://127.0.0.1:12345/api/desktop/auth/authorize?test=1").unwrap();
        assert_eq!(local_authorization(&local).unwrap(), local.as_str());
        for value in [
            "https://example.invalid/api/desktop/auth/authorize",
            "http://127.0.0.1:12345/other",
            "http://example.invalid@127.0.0.1/api/desktop/auth/authorize",
        ] {
            assert!(local_authorization(&Url::parse(value).unwrap()).is_err());
        }
    }

    #[test]
    fn smoke_sign_in_and_sign_out_use_only_one_in_memory_entry() {
        let entry = session_entry().unwrap();
        assert!(entry
            .get_credential()
            .downcast_ref::<keyring::mock::MockCredential>()
            .is_some());
        assert!(load_stored_session().unwrap().is_none());
        let session = DesktopSession {
            api_base_url: "http://127.0.0.1:12345".into(),
            user: DesktopUser {
                id: "local-test".into(),
                username: "Smoke".into(),
                avatar: None,
                scopes: vec![],
            },
            access_token: "test-only".into(),
            refresh_token: "test-only".into(),
            expires_at: 0,
        };
        persist_session(&session).unwrap();
        assert_eq!(
            load_stored_session().unwrap().unwrap().user.id,
            session.user.id
        );
        clear_stored_session();
        assert!(load_stored_session().unwrap().is_none());
    }
}
