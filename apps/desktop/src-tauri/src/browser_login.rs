use super::*;
use futures_util::future::{select, Either};
use std::future::Future;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

const DECLINED: &str = "You canceled the request in your browser.";
const CANCELLED: &str = "desktop_login_cancelled";
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Default)]
pub(super) struct Approvals {
    // Dropping the sender closes the previous request, including its loopback listener.
    active: Mutex<Option<(String, oneshot::Sender<()>)>>,
}

impl Approvals {
    pub(super) fn finish(&self, request: Option<&str>) -> Result<bool, String> {
        let mut active = self.active.lock().map_err(lock_error)?;
        Ok(active
            .take_if(|(id, _)| request.is_none_or(|expected| expected == id))
            .is_some())
    }

    pub(super) async fn run<T>(
        &self,
        id: String,
        work: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let (signal, cancelled) = oneshot::channel();
        *self.active.lock().map_err(lock_error)? = Some((id.clone(), signal));
        if let Either::Right((result, _)) = select(cancelled, Box::pin(work)).await {
            if self.finish(Some(&id))? {
                return result;
            }
        }
        Err(CANCELLED.into())
    }
}

pub(super) async fn connect(
    _app: &tauri::AppHandle,
    api_base_url: &str,
    scopes: &str,
) -> Result<DesktopSession, String> {
    let PendingLogin {
        listener,
        authorize_url,
        redirect_uri,
        state,
        code_verifier,
    } = begin_login(api_base_url, scopes).await?;
    #[cfg(feature = "test-hooks")]
    smoke_login::open_browser(_app, &authorize_url)?;
    #[cfg(not(feature = "test-hooks"))]
    open::that(authorize_url.as_str()).map_err(|error| error.to_string())?;
    let callback = tokio::time::timeout(
        LOGIN_TIMEOUT,
        wait_for_login_callback(listener, &state, &redirect_uri),
    )
    .await
    .map_err(|_| "Sign-in timed out. Try again to open a new browser tab.".to_string())??;
    let token = exchange_authorization_code(
        api_base_url,
        &callback.code,
        &callback.redirect_uri,
        &code_verifier,
    )
    .await?;
    Ok(session_from_token_response(api_base_url, token))
}

struct PendingLogin {
    listener: TcpListener,
    authorize_url: Url,
    redirect_uri: String,
    state: String,
    code_verifier: String,
}

struct LoginCallback {
    code: String,
    redirect_uri: String,
}

async fn begin_login(api_base_url: &str, scopes: &str) -> Result<PendingLogin, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/auth/callback");
    let state = random_url_token(32)?;
    let code_verifier = random_url_token(32)?;
    let code_challenge = pkce_challenge(&code_verifier);
    let mut authorize_url = Url::parse(&format!("{api_base_url}/api/desktop/auth/authorize"))
        .map_err(|error| error.to_string())?;
    authorize_url
        .query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("code_challenge", &code_challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("scope", scopes)
        .append_pair("state", &state);
    Ok(PendingLogin {
        listener,
        authorize_url,
        redirect_uri,
        state,
        code_verifier,
    })
}

async fn wait_for_login_callback(
    listener: TcpListener,
    expected_state: &str,
    redirect_uri: &str,
) -> Result<LoginCallback, String> {
    loop {
        let (mut stream, _) = listener.accept().await.map_err(|error| error.to_string())?;
        let mut request = String::new();
        let mut incoming = BufReader::new((&mut stream).take(4096));
        let read = incoming
            .read_line(&mut request)
            .await
            .map_err(|error| error.to_string())?;
        if read == 0 {
            continue;
        }
        let callback = parse_callback_request(&request, expected_state, redirect_uri);
        let body = match &callback {
            Ok(_) => {
                "Chronote Desktop received your approval. Return to the app to finish signing in."
            }
            Err(error) if error == DECLINED => "Request canceled. You can close this tab.",
            Err(_) => "Chronote Desktop did not connect. You can close this tab and try again.",
        };
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(), body,
        );
        let _ = stream.write_all(response.as_bytes()).await;
        return callback;
    }
}

fn parse_callback_request(
    request: &str,
    expected_state: &str,
    redirect_uri: &str,
) -> Result<LoginCallback, String> {
    let request_target = request
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .ok_or_else(|| "Invalid callback request.".to_string())?;
    let callback_url = Url::parse(&format!("http://127.0.0.1{request_target}"))
        .map_err(|error| error.to_string())?;
    if callback_url.path() != "/auth/callback" {
        return Err("Unexpected callback path.".to_string());
    }
    let query: HashMap<String, String> = callback_url.query_pairs().into_owned().collect();
    if query.get("state").map(String::as_str) != Some(expected_state) {
        return Err("Sign-in state did not match.".to_string());
    }
    if let Some(error) = query.get("error") {
        if error == "access_denied" {
            return Err(DECLINED.into());
        }
        return Err(query
            .get("error_description")
            .cloned()
            .unwrap_or_else(|| error.clone()));
    }
    let code = query
        .get("code")
        .cloned()
        .ok_or_else(|| "Authorization code missing from callback.".to_string())?;
    Ok(LoginCallback {
        code,
        redirect_uri: redirect_uri.to_string(),
    })
}

async fn exchange_authorization_code(
    api_base_url: &str,
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
) -> Result<TokenResponse, String> {
    let client = desktop_client()?;
    post_json(
        &client,
        &format!("{api_base_url}/api/desktop/auth/token"),
        &TokenRequest {
            grant_type: "authorization_code",
            code: Some(code),
            redirect_uri: Some(redirect_uri),
            code_verifier: Some(code_verifier),
            refresh_token: None,
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::runtime::Builder;

    fn run_test(test: impl Future<Output = ()>) {
        Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                tokio::time::timeout(Duration::from_secs(5), test)
                    .await
                    .unwrap()
            });
    }

    #[test]
    fn closing_a_sign_in_drops_the_listener_and_allows_a_new_request() {
        run_test(async {
            let approvals = Arc::new(Approvals::default());
            let pending = Arc::clone(&approvals);
            let (started, ready) = oneshot::channel();
            let waiting = tokio::spawn(async move {
                pending
                    .run("first".into(), async move {
                        let page = begin_login("http://127.0.0.1", DESKTOP_SCOPES).await?;
                        started.send(page.listener.local_addr().unwrap()).unwrap();
                        wait_for_login_callback(page.listener, &page.state, &page.redirect_uri)
                            .await?;
                        Ok(())
                    })
                    .await
            });
            let address = ready.await.unwrap();
            assert!(!approvals.finish(Some("old")).unwrap());
            assert!(approvals.finish(Some("first")).unwrap());
            assert_eq!(waiting.await.unwrap().unwrap_err(), CANCELLED);
            assert!(TcpListener::bind(address).await.is_ok());
            assert_eq!(
                approvals
                    .run("again".into(), async { Ok(7) })
                    .await
                    .unwrap(),
                7
            );
            assert!(!approvals.finish(None).unwrap());
        });
    }

    #[test]
    fn a_late_cancel_cannot_stop_the_next_approval() {
        run_test(async {
            let approvals = Arc::new(Approvals::default());
            let pending = Arc::clone(&approvals);
            let (started, ready) = oneshot::channel();
            let waiting = tokio::spawn(async move {
                pending
                    .run("old".into(), async move {
                        started.send(()).unwrap();
                        std::future::pending::<Result<(), String>>().await
                    })
                    .await
            });
            ready.await.unwrap();
            let replacement = approvals
                .run("new".into(), async {
                    assert_eq!(waiting.await.unwrap().unwrap_err(), CANCELLED);
                    assert!(!approvals.finish(Some("old")).unwrap());
                    Ok("approved")
                })
                .await;
            assert_eq!(replacement.unwrap(), "approved");
        });
    }

    #[test]
    fn a_browser_cancellation_is_distinct_from_a_connection_failure() {
        let callback = parse_callback_request(
            "GET /auth/callback?state=local&error=access_denied HTTP/1.1",
            "local",
            "http://127.0.0.1/auth/callback",
        );
        assert!(matches!(callback, Err(message) if message == DECLINED));
    }
}
