//! Isolated HTTP fixtures exercise settings context changes; no application service is launched.
use capsnap_store::{LocalStore, MenuSource, NewMenuItem, Setting};
use capsnap_sync::{
    SyncError, choose_location_id, refresh, save_menu_for_location, sign_in, sign_out,
};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const ME: &str = r#"{"staff":{"id":"staff","displayName":"Maya","role":"manager"},"organization":{"id":"org","name":"Kitchen"},"locations":[{"id":"a","name":"A","timezone":"UTC"},{"id":"b","name":"B","timezone":"UTC"}]}"#;
const MENU_A: &str = r#"[{"id":"a1","name":"A dish","category":"Mains"}]"#;
const MENU_B: &str = r#"[{"id":"b1","name":"B dish","category":"Mains"}]"#;

struct Rig {
    _dir: tempfile::TempDir,
    phone: LocalStore,
    base: String,
    requests: Arc<Mutex<Vec<String>>>,
    fixture: tokio::task::JoinHandle<()>,
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.fixture.abort();
    }
}

async fn rig(fail_b: bool, fail_a: bool) -> Rig {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let log = requests.clone();
    let fixture = tokio::spawn(async move {
        loop {
            let Ok((mut conn, _)) = listener.accept().await else {
                break;
            };
            let log = log.clone();
            tokio::spawn(async move {
                let mut buf = vec![0; 16384];
                let n = conn.read(&mut buf).await.unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]);
                let first = head.lines().next().unwrap_or("").to_owned();
                log.lock().unwrap().push(first.clone());
                let path = first.split_whitespace().nth(1).unwrap_or("");
                let method = first.split_whitespace().next().unwrap_or("");
                let (status, body) = match (method, path) {
                    ("POST", "/api/v1/auth/sessions") => (
                        200,
                        format!(
                            "{{\"token\":\"token\",\"expiresAt\":\"2099-01-01T00:00:00Z\",{}",
                            &ME[1..]
                        ),
                    ),
                    ("GET", "/api/v1/me") => (200, ME.to_owned()),
                    ("GET", "/api/v1/locations/a/menu-items") if fail_a => (
                        500,
                        r#"{"error":"failure","message":"fixture failure"}"#.to_owned(),
                    ),
                    ("GET", "/api/v1/locations/b/menu-items") if fail_b => (
                        500,
                        r#"{"error":"failure","message":"fixture failure"}"#.to_owned(),
                    ),
                    (_, "/api/v1/locations/a/menu-items") => (200, MENU_A.to_owned()),
                    (_, "/api/v1/locations/b/menu-items") => (200, MENU_B.to_owned()),
                    ("DELETE", "/api/v1/auth/sessions/current") => (204, String::new()),
                    _ => (
                        404,
                        r#"{"error":"missing","message":"missing fixture"}"#.to_owned(),
                    ),
                };
                let response = format!(
                    "HTTP/1.1 {status} X\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                let _ = conn.write_all(response.as_bytes()).await;
                let _ = conn.shutdown().await;
            });
        }
    });
    let dir = tempfile::tempdir().unwrap();
    let phone = LocalStore::open(&dir.path().join("phone.db"))
        .await
        .unwrap();
    phone.set_setting(Setting::ServerUrl, &base).await.unwrap();
    phone
        .set_setting(Setting::SessionToken, "token")
        .await
        .unwrap();
    phone.set_setting(Setting::LocationId, "a").await.unwrap();
    phone.set_setting(Setting::LocationName, "A").await.unwrap();
    phone
        .set_setting(Setting::StaffDisplayName, "Maya")
        .await
        .unwrap();
    phone
        .replace_menu(
            "a",
            MenuSource::Server,
            &[NewMenuItem {
                id: "a1",
                name: "Original A",
                category: "Mains",
                is_active: true,
            }],
        )
        .await
        .unwrap();
    Rig {
        _dir: dir,
        phone,
        base,
        requests,
        fixture,
    }
}

#[tokio::test]
async fn failed_target_menu_keeps_previous_location_and_cache() {
    let r = rig(true, false).await;
    assert!(matches!(
        choose_location_id(&r.phone, "b").await,
        Err(SyncError::Server(_))
    ));
    assert_eq!(
        r.phone
            .setting(Setting::LocationId)
            .await
            .unwrap()
            .as_deref(),
        Some("a")
    );
    assert_eq!(
        r.phone
            .setting(Setting::LocationName)
            .await
            .unwrap()
            .as_deref(),
        Some("A")
    );
    assert_eq!(r.phone.menu_items("a").await.unwrap()[0].name, "Original A");
    assert!(r.phone.menu_items("b").await.unwrap().is_empty());
    assert!(
        !r.requests
            .lock()
            .unwrap()
            .iter()
            .any(|s| s == "GET /api/v1/locations/a/menu-items HTTP/1.1")
    );
}

#[tokio::test]
async fn stale_import_location_is_rejected_before_http_replace() {
    let r = rig(false, false).await;
    choose_location_id(&r.phone, "b").await.unwrap();
    let err = save_menu_for_location(&r.phone, vec![], "a")
        .await
        .unwrap_err();
    assert!(err.to_string().contains("location changed"));
    assert!(
        !r.requests
            .lock()
            .unwrap()
            .iter()
            .any(|s| s.starts_with("PUT "))
    );
    assert_eq!(r.phone.menu_items("a").await.unwrap()[0].name, "Original A");
    assert_eq!(r.phone.menu_items("b").await.unwrap()[0].name, "B dish");
}

#[tokio::test]
async fn menu_save_uses_response_without_a_second_fallible_get() {
    let r = rig(false, true).await;
    save_menu_for_location(&r.phone, vec![], "a").await.unwrap();
    assert_eq!(r.phone.menu_items("a").await.unwrap()[0].name, "A dish");
    assert_eq!(r.requests.lock().unwrap().len(), 1);
    assert!(r.requests.lock().unwrap()[0].starts_with("PUT /api/v1/locations/a/menu-items "));
}

#[tokio::test]
async fn refresh_and_location_change_preserve_greeting_but_update_account_identity() {
    let r = rig(false, false).await;
    r.phone
        .set_setting(Setting::StaffDisplayName, "Chef")
        .await
        .unwrap();
    refresh(&r.phone).await.unwrap();
    choose_location_id(&r.phone, "b").await.unwrap();
    assert_eq!(
        r.phone
            .setting(Setting::GreetingName)
            .await
            .unwrap()
            .as_deref(),
        Some("Chef")
    );
    assert_eq!(
        r.phone
            .setting(Setting::StaffDisplayName)
            .await
            .unwrap()
            .as_deref(),
        Some("Maya")
    );
    sign_out(&r.phone).await.unwrap();
    assert_eq!(
        r.phone
            .setting(Setting::GreetingName)
            .await
            .unwrap()
            .as_deref(),
        Some("Chef")
    );
    assert_eq!(
        r.phone.setting(Setting::StaffDisplayName).await.unwrap(),
        None
    );
}

#[tokio::test]
async fn failed_sign_in_menu_does_not_commit_new_session_or_location() {
    let r = rig(false, true).await;
    r.phone.clear_setting(Setting::SessionToken).await.unwrap();
    assert!(matches!(
        sign_in(&r.phone, &r.base, "maya", "secret", "fixture").await,
        Err(SyncError::Server(_))
    ));
    assert_eq!(r.phone.setting(Setting::SessionToken).await.unwrap(), None);
    assert_eq!(
        r.phone
            .setting(Setting::LocationId)
            .await
            .unwrap()
            .as_deref(),
        Some("a")
    );
    assert_eq!(r.phone.menu_items("a").await.unwrap()[0].name, "Original A");
}
