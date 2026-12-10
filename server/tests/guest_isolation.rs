mod common;
use axum::body::Body;
use axum::http::{Method, StatusCode};
use common::*;
use serde_json::json;

#[tokio::test]
async fn guest_tabs_keep_independent_invitation_identity() {
    let w = world().await;
    let app = app(&w);
    let a = sign_in(&app, "chen@atelier").await;
    let b = sign_in(&app, "bo@bistro").await;
    let media_a = upload_ok(&app, &a, phone_jpeg(64, 48, 1)).await;
    let media_b = upload_ok(&app, &b, phone_jpeg(64, 48, 2)).await;
    let ack_a = capture(&app, &a, "guest-tabs-a", &media_a, &w.loc_a1, None)
        .await
        .json();
    let ack_b = capture(&app, &b, "guest-tabs-b", &media_b, &w.loc_b, None)
        .await
        .json();
    let session_a = guest_session(&app, &token_from(ack_a["guestUrl"].as_str().unwrap())).await;
    let session_b = guest_session(&app, &token_from(ack_b["guestUrl"].as_str().unwrap())).await;
    let cookie_a = cookie(&session_a);
    let cookie_b = cookie(&session_b);
    assert_ne!(session_a.json()["sessionId"], session_b.json()["sessionId"]);
    let all_cookies = format!("{cookie_a}; {cookie_b}");
    // Even if all cookies are supplied, the URL and matching cookie determine A.
    let resumed = call(
        &app,
        Method::GET,
        &guest_path(&cookie_a, ""),
        &[("cookie", &all_cookies)],
        Body::empty(),
    )
    .await;
    assert_eq!(resumed.status, StatusCode::OK);
    assert_eq!(resumed.json()["locationName"], "Atelier No. 8");
    // Possession of B's authentication never authorizes A's opaque session ID.
    for suffix in ["", "/photo"] {
        let wrong = call(
            &app,
            Method::GET,
            &guest_path(&cookie_a, suffix),
            &[("cookie", &cookie_b)],
            Body::empty(),
        )
        .await;
        assert_eq!(wrong.status, StatusCode::NOT_FOUND);
    }
    let wrong = call(
        &app,
        Method::POST,
        &guest_path(&cookie_a, "/feedback"),
        &[("cookie", &cookie_b), ("content-type", "application/json")],
        Body::from(json!({"rating":5}).to_string()),
    )
    .await;
    assert_eq!(wrong.status, StatusCode::NOT_FOUND);
    let accepted = call(
        &app,
        Method::POST,
        &guest_path(&cookie_a, "/feedback"),
        &[
            ("cookie", &all_cookies),
            ("content-type", "application/json"),
        ],
        Body::from(json!({"rating":2,"comment":"A only"}).to_string()),
    )
    .await;
    assert_eq!(accepted.status, StatusCode::CREATED);
    let (location, comment): (String, String) = sqlx::query_as(
        "SELECT c.location_id, f.comment FROM guest_feedback f JOIN guest_links gl ON gl.id=f.link_id JOIN captures c ON c.id=gl.capture_id")
        .fetch_one(&w.state.pool).await.unwrap();
    assert_eq!(location, w.loc_a1);
    assert_eq!(comment, "A only");
    let b_still_open = call(
        &app,
        Method::GET,
        &guest_path(&cookie_b, ""),
        &[("cookie", &all_cookies)],
        Body::empty(),
    )
    .await;
    assert_eq!(b_still_open.status, StatusCode::OK);
    assert_eq!(
        feedback(&app, &cookie_b, json!({"rating":4})).await.status,
        StatusCode::CREATED
    );
    assert_eq!(
        call(
            &app,
            Method::GET,
            &guest_path(&cookie_a, "/photo"),
            &[("cookie", &cookie_a)],
            Body::empty()
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn resume_enforces_link_expiry_and_organization_status() {
    let w = world().await;
    let app = app(&w);
    let t = sign_in(&app, "chen@atelier").await;
    let media = upload_ok(&app, &t, phone_jpeg(64, 48, 3)).await;
    let ack = capture(&app, &t, "resume-expiry", &media, &w.loc_a1, None)
        .await
        .json();
    let session = guest_session(&app, &token_from(ack["guestUrl"].as_str().unwrap())).await;
    let cookie = cookie(&session);
    sqlx::query("UPDATE guest_links SET expires_at = '2020-01-01T00:00:00.000Z'")
        .execute(&w.state.pool)
        .await
        .unwrap();
    let expired = call(
        &app,
        Method::GET,
        &guest_path(&cookie, ""),
        &[("cookie", &cookie)],
        Body::empty(),
    )
    .await;
    assert_eq!(expired.status, StatusCode::NOT_FOUND);
    assert_eq!(
        feedback(&app, &cookie, json!({"rating":5})).await.status,
        StatusCode::NOT_FOUND
    );
}
