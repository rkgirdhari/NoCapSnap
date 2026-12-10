use capsnap_store::{LocalStore, MenuSource, NewMenuItem, Setting};

async fn store() -> (tempfile::TempDir, LocalStore) {
    let dir = tempfile::tempdir().unwrap();
    let store = LocalStore::open(&dir.path().join("settings.db"))
        .await
        .unwrap();
    (dir, store)
}

fn dish<'a>(id: &'a str, name: &'a str) -> NewMenuItem<'a> {
    NewMenuItem {
        id,
        name,
        category: "Mains",
        is_active: true,
    }
}

#[tokio::test]
async fn fetched_menu_and_location_commit_together() {
    let (_dir, store) = store().await;
    store.set_setting(Setting::LocationId, "a").await.unwrap();
    store.set_setting(Setting::LocationName, "A").await.unwrap();
    store
        .replace_menu("a", MenuSource::Server, &[dish("a1", "A dish")])
        .await
        .unwrap();
    store
        .replace_menu_and_settings(
            "b",
            MenuSource::Server,
            &[dish("b1", "B dish")],
            &[(Setting::LocationId, "b"), (Setting::LocationName, "B")],
        )
        .await
        .unwrap();
    assert_eq!(
        store.setting(Setting::LocationId).await.unwrap().as_deref(),
        Some("b")
    );
    assert_eq!(
        store
            .setting(Setting::LocationName)
            .await
            .unwrap()
            .as_deref(),
        Some("B")
    );
    assert_eq!(store.menu_items("b").await.unwrap()[0].name, "B dish");
    assert_eq!(store.menu_items("a").await.unwrap()[0].name, "A dish");
}

#[tokio::test]
async fn invalid_setting_rolls_back_new_menu_and_location() {
    let (_dir, store) = store().await;
    store.set_setting(Setting::LocationId, "a").await.unwrap();
    store.set_setting(Setting::LocationName, "A").await.unwrap();
    store
        .replace_menu("b", MenuSource::Server, &[dish("b1", "Original B")])
        .await
        .unwrap();
    let invalid_name = "x".repeat(257);
    assert!(
        store
            .replace_menu_and_settings(
                "b",
                MenuSource::Server,
                &[dish("b2", "Replacement B")],
                &[
                    (Setting::LocationId, "b"),
                    (Setting::LocationName, &invalid_name)
                ],
            )
            .await
            .is_err()
    );
    assert_eq!(
        store.setting(Setting::LocationId).await.unwrap().as_deref(),
        Some("a")
    );
    assert_eq!(
        store
            .setting(Setting::LocationName)
            .await
            .unwrap()
            .as_deref(),
        Some("A")
    );
    assert_eq!(store.menu_items("b").await.unwrap()[0].name, "Original B");
}

#[tokio::test]
async fn invalid_menu_rolls_back_cache_and_keeps_old_context() {
    let (_dir, store) = store().await;
    store.set_setting(Setting::LocationId, "a").await.unwrap();
    store
        .replace_menu("b", MenuSource::Server, &[dish("b1", "Original B")])
        .await
        .unwrap();
    assert!(
        store
            .replace_menu_and_settings(
                "b",
                MenuSource::Server,
                &[dish("same", "One"), dish("same", "Two")],
                &[(Setting::LocationId, "b")],
            )
            .await
            .is_err()
    );
    assert_eq!(
        store.setting(Setting::LocationId).await.unwrap().as_deref(),
        Some("a")
    );
    assert_eq!(store.menu_items("b").await.unwrap()[0].name, "Original B");
}

#[tokio::test]
async fn migration_preserves_legacy_greeting_and_never_overwrites_new_or_blank_override() {
    let (_dir, store) = store().await;
    store
        .set_setting(Setting::StaffDisplayName, "Chef")
        .await
        .unwrap();
    store.preserve_legacy_greeting().await.unwrap();
    store
        .set_setting(Setting::StaffDisplayName, "Maya")
        .await
        .unwrap();
    store.preserve_legacy_greeting().await.unwrap();
    assert_eq!(
        store
            .setting(Setting::GreetingName)
            .await
            .unwrap()
            .as_deref(),
        Some("Chef")
    );
    assert_eq!(
        store
            .setting(Setting::StaffDisplayName)
            .await
            .unwrap()
            .as_deref(),
        Some("Maya")
    );
    store.set_setting(Setting::GreetingName, "").await.unwrap();
    store.preserve_legacy_greeting().await.unwrap();
    assert_eq!(
        store
            .setting(Setting::GreetingName)
            .await
            .unwrap()
            .as_deref(),
        Some("")
    );
}
