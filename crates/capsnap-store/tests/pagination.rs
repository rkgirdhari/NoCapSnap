use std::collections::HashSet;

use capsnap_store::{LocalStore, NewCapture};

async fn add(store: &LocalStore, id: &str, at: &str) {
    store
        .enqueue(&NewCapture {
            client_id: id,
            staff_id: "pagination-test",
            media_sha256: &"b".repeat(64),
            capture_time_utc: at,
            location_id: Some("real-location"),
            ..NewCapture::default()
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn pages_reach_every_capture_beyond_1000_with_stable_timestamp_id_order() {
    let dir = tempfile::tempdir().unwrap();
    let store = LocalStore::open(&dir.path().join("pages.db"))
        .await
        .unwrap();
    for i in 0..1107 {
        add(&store, &format!("c-{i:04}"), "2026-12-10T12:00:00Z").await;
    }
    // Insert last but capture earlier: timestamp must take precedence over id.
    add(&store, "oldest-pending", "2026-12-01T12:00:00Z").await;
    let mut all = Vec::new();
    loop {
        let page = store.list_captures(137, all.len() as i64).await.unwrap();
        if page.is_empty() {
            break;
        }
        all.extend(page.into_iter().map(|c| c.client_id));
    }
    let mut expected: Vec<_> = (0..1107).rev().map(|i| format!("c-{i:04}")).collect();
    expected.push("oldest-pending".into());
    assert_eq!(all, expected);
    assert_eq!(
        all.iter().collect::<HashSet<_>>().len(),
        1108,
        "no overlaps or gaps"
    );
    let oldest = store.list_captures(500, 1107).await.unwrap();
    assert_eq!(oldest.len(), 1);
    assert_eq!(oldest[0].client_id, "oldest-pending");
    assert_eq!(oldest[0].sync_state, "pending");
    assert!(store.list_captures(200, 1108).await.unwrap().is_empty());
    assert_eq!(
        store.list_recent(200).await.unwrap(),
        store.list_captures(200, 0).await.unwrap()
    );
    assert_eq!(
        store.list_captures(5000, 0).await.unwrap().len(),
        1000,
        "native page cap is retained"
    );
    store.close().await;
}

#[tokio::test]
async fn page_inputs_are_bounded_and_negative_offset_does_not_skip_rows() {
    let dir = tempfile::tempdir().unwrap();
    let store = LocalStore::open(&dir.path().join("clamps.db"))
        .await
        .unwrap();
    add(&store, "earlier", "2026-12-10T10:00:00Z").await;
    add(&store, "later", "2026-12-10T12:00:00Z").await;
    let page = store.list_captures(0, -9).await.unwrap();
    assert_eq!(page.len(), 1);
    assert_eq!(page[0].client_id, "later");
    assert_eq!(
        store.list_captures(1, 1).await.unwrap()[0].client_id,
        "earlier"
    );
    assert!(store.list_captures(10, i64::MAX).await.unwrap().is_empty());
    store.close().await;
}
