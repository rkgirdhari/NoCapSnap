use capsnap_store::{DEMO_LOCATION_ID, LocalStore, MostCaptured, NewCapture};

async fn add(store: &LocalStore, id: &str, at: &str, dish: Option<&str>, location: Option<&str>) {
    store
        .enqueue(&NewCapture {
            client_id: id,
            staff_id: "activity-test",
            media_sha256: &"a".repeat(64),
            capture_time_utc: at,
            dish_name: dish,
            location_id: location,
            ..NewCapture::default()
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn exact_activity_and_ranking_include_all_2000_captures() {
    let dir = tempfile::tempdir().unwrap();
    let store = LocalStore::open(&dir.path().join("activity.db"))
        .await
        .unwrap();
    for i in 0..2000 {
        let (at, dish) = if i < 1200 {
            ("2026-12-10T10:00:00Z", "A")
        } else {
            ("2026-12-10T12:00:00Z", "B")
        };
        add(
            &store,
            &format!("c-{i:04}"),
            at,
            Some(dish),
            Some("real-location"),
        )
        .await;
    }
    // The latest acknowledgement belongs to a capture hidden by the recent page.
    store
        .mark_synced("c-0000", "2026-12-10T13:00:00Z")
        .await
        .unwrap();
    let recent = store.list_recent(1000).await.unwrap();
    assert_eq!(recent.len(), 1000);
    assert_eq!(
        recent
            .iter()
            .filter(|c| c.dish_name.as_deref() == Some("B"))
            .count(),
        800
    );
    assert!(!recent.iter().any(|c| c.client_id == "c-0000"));

    let summary = store
        .activity_summary(
            "2026-12-10T00:00:00Z",
            "2026-12-11T00:00:00Z",
            "2026-12-03T14:00:00Z",
            "2026-12-10T14:00:00Z",
        )
        .await
        .unwrap();
    assert_eq!(summary.today, 2000);
    assert_eq!(summary.week, 2000);
    assert_eq!(summary.total, 2000);
    assert_eq!(summary.pending, 1999);
    assert_eq!(summary.last_synced.as_deref(), Some("2026-12-10T13:00:00Z"));
    assert_eq!(
        summary.most_captured,
        vec![
            MostCaptured {
                name: "A".into(),
                count: 1200
            },
            MostCaptured {
                name: "B".into(),
                count: 800
            },
        ]
    );
    store.close().await;
}

#[tokio::test]
async fn bounds_use_instants_pending_is_syncable_and_latest_ack_is_whole_store() {
    let dir = tempfile::tempdir().unwrap();
    let store = LocalStore::open(&dir.path().join("bounds.db"))
        .await
        .unwrap();
    let rows = [
        (
            "before-week",
            "2026-12-03T05:59:59.999Z",
            Some("Old"),
            Some("real"),
        ),
        (
            "at-week",
            "2026-12-03T01:00:00-05:00",
            Some("Alpha"),
            Some("real"),
        ),
        (
            "before-day",
            "2026-12-10T05:59:59.999Z",
            Some("Alpha"),
            Some("real"),
        ),
        (
            "at-day",
            "2026-12-10T00:00:00-06:00",
            Some("Beta"),
            Some(DEMO_LOCATION_ID),
        ),
        ("within-day", "2026-12-10T08:00:00Z", Some("Beta"), None),
        ("at-now", "2026-12-10T12:00:00Z", None, Some("real")),
        (
            "after-now",
            "2026-12-10T12:00:00.001Z",
            Some("Future"),
            Some("real"),
        ),
        (
            "at-day-end",
            "2026-12-11T00:00:00-06:00",
            Some("Future"),
            Some("real"),
        ),
    ];
    for (id, at, dish, location) in rows {
        add(&store, id, at, dish, location).await;
    }
    store
        .mark_synced("before-week", "2026-12-10T10:00:00Z")
        .await
        .unwrap();
    store
        .mark_synced("at-week", "2026-12-10T11:00:00+02:00")
        .await
        .unwrap();
    let summary = store
        .activity_summary(
            "2026-12-10T00:00:00-06:00",
            "2026-12-11T00:00:00-06:00",
            "2026-12-03T06:00:00Z",
            "2026-12-10T12:00:00Z",
        )
        .await
        .unwrap();
    assert_eq!(
        summary.today, 4,
        "day end is exclusive; future-in-day is still today"
    );
    assert_eq!(summary.week, 5, "week start and now are inclusive");
    assert_eq!(summary.total, 8);
    assert_eq!(
        summary.pending, 4,
        "demo and locationless pending are not syncable"
    );
    assert_eq!(
        summary.last_synced.as_deref(),
        Some("2026-12-10T10:00:00Z"),
        "compare ack instants, not timestamp strings"
    );
    assert_eq!(
        summary.most_captured,
        vec![
            MostCaptured {
                name: "Alpha".into(),
                count: 2
            },
            MostCaptured {
                name: "Beta".into(),
                count: 2
            },
            MostCaptured {
                name: "Unlabelled dish".into(),
                count: 1
            },
        ]
    );
    store.close().await;
}

#[tokio::test]
async fn empty_store_returns_zero_counts_no_ack_and_no_rankings() {
    let dir = tempfile::tempdir().unwrap();
    let store = LocalStore::open(&dir.path().join("empty.db"))
        .await
        .unwrap();
    let summary = store
        .activity_summary(
            "2026-12-10T00:00:00Z",
            "2026-12-11T00:00:00Z",
            "2026-12-03T12:00:00Z",
            "2026-12-10T12:00:00Z",
        )
        .await
        .unwrap();
    assert_eq!(
        (summary.today, summary.week, summary.pending, summary.total),
        (0, 0, 0, 0)
    );
    assert_eq!(summary.last_synced, None);
    assert!(summary.most_captured.is_empty());
    store.close().await;
}

#[tokio::test]
async fn top_three_are_grouped_and_ties_are_deterministic() {
    let dir = tempfile::tempdir().unwrap();
    let store = LocalStore::open(&dir.path().join("rank.db")).await.unwrap();
    for (i, name) in ["Zebra", "Beta", "Alpha", "Delta", "Beta", "Alpha"]
        .into_iter()
        .enumerate()
    {
        add(
            &store,
            &format!("c-{i}"),
            "2026-12-10T10:00:00Z",
            Some(name),
            Some("real"),
        )
        .await;
    }
    let summary = store
        .activity_summary(
            "2026-12-10T00:00:00Z",
            "2026-12-11T00:00:00Z",
            "2026-12-03T12:00:00Z",
            "2026-12-10T12:00:00Z",
        )
        .await
        .unwrap();
    assert_eq!(
        summary.most_captured,
        vec![
            MostCaptured {
                name: "Alpha".into(),
                count: 2
            },
            MostCaptured {
                name: "Beta".into(),
                count: 2
            },
            MostCaptured {
                name: "Delta".into(),
                count: 1
            },
        ]
    );
    store.close().await;
}
