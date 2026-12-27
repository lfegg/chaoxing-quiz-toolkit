use super::*;

#[test]
fn directory_keeps_relative_paths_and_groups_only_bank_assets() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::create_dir(root.join("assets")).unwrap();
    for name in [
        "章节.json",
        "assets/图.PNG",
        "章节.md",
        "重复.zip",
        "script.exe",
    ] {
        fs::write(root.join(name), b"synthetic").unwrap();
    }
    let mut selection = Selection::default();
    selection.add(root, "directory").unwrap();
    let mut paths: Vec<_> = selection
        .entries
        .iter()
        .map(|file| file.relative_path.as_str())
        .collect();
    paths.sort_unstable();
    assert_eq!(paths, ["assets/图.PNG", "章节.json"]);
    assert_eq!(
        selection.entries[0].source_id,
        selection.entries[1].source_id
    );
    assert_ne!(selection.entries[0].handle, selection.entries[1].handle);
    assert_eq!(selection.total, 18);
}

#[test]
fn selected_files_use_separate_sources_and_one_shot_chunk_handles() {
    let dir = tempfile::tempdir().unwrap();
    let paths = [dir.path().join("一.ZIP"), dir.path().join("二.json")];
    let mut selection = Selection::default();
    for file in &paths {
        fs::write(file, vec![7; MAX_CHUNK as usize + 1]).unwrap();
        selection.add(file, "files").unwrap();
    }
    let first = &selection.entries[0];
    assert_ne!(first.source_id, selection.entries[1].source_id);
    assert_eq!(first.relative_path, "一.ZIP");
    let mut session = Session {
        readers: selection.readers,
        ..Session::default()
    };
    assert!(session.read("unknown").is_err());
    assert_eq!(
        session.read(&first.handle).unwrap().len(),
        MAX_CHUNK as usize
    );
    assert_eq!(session.read(&first.handle).unwrap(), [7]);
    assert!(session.read(&first.handle).is_err());
    assert_eq!(session.readers.len(), 1);
}

#[test]
fn selection_bounds_and_file_filter_apply_before_reading() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("题库.json");
    fs::write(&path, b"{}").unwrap();
    let mut selection = Selection {
        total: MAX_TOTAL - 1,
        ..Selection::default()
    };
    assert!(selection.add(&path, "files").is_err());
    assert!(selection.readers.is_empty());
    assert!(selection
        .collect(&path, dir.path(), "x", "directory", 41)
        .is_err());
    selection.visited = 20_000;
    assert!(selection.add(&path, "backup").is_err());

    let image = dir.path().join("image.png");
    fs::write(&image, b"image").unwrap();
    let mut selection = Selection::default();
    selection.add(&image, "backup").unwrap();
    selection.add(&image, "files").unwrap();
    assert!(selection.entries.is_empty());
}

#[test]
fn backup_replaces_previous_copy_only_on_last_byte() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("备份.zip");
    fs::write(&target, b"old").unwrap();
    let writer = Writer::create(target.clone(), "zip", 4).unwrap();
    let handle = writer.handle.clone();
    let mut session = Session {
        writer: Some(writer),
        ..Session::default()
    };
    session.write(&handle, b"ab").unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"old");
    session.write(&handle, b"cd").unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"abcd");
    assert!(session.write(&handle, b"e").is_err());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn invalid_or_interrupted_save_keeps_original_and_drops_temporary_file() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("旧.json");
    fs::write(&target, b"old").unwrap();
    for (valid_handle, bytes) in [(false, vec![1]), (true, vec![]), (true, vec![1, 2, 3])] {
        let writer = Writer::create(target.clone(), "json", 2).unwrap();
        let handle = if valid_handle {
            writer.handle.clone()
        } else {
            "bad".into()
        };
        let mut session = Session {
            writer: Some(writer),
            ..Session::default()
        };
        assert!(session.write(&handle, &bytes).is_err());
        assert!(session.writer.is_none());
    }
    let writer = Writer::create(target.clone(), "json", 2).unwrap();
    let handle = writer.handle.clone();
    let mut cancelled = Session {
        writer: Some(writer),
        ..Session::default()
    };
    cancelled.write(&handle, &[1]).unwrap();
    drop(cancelled);
    assert_eq!(fs::read(&target).unwrap(), b"old");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn backup_name_size_and_selected_extension_are_checked() {
    assert_eq!(
        backup_extension("拾题-完整备份-2026-12-27.zip", MAX_TOTAL).unwrap(),
        "zip"
    );
    assert_eq!(
        backup_extension("拾题-学习进度-2026-12-27.JSON", 3).unwrap(),
        "json"
    );
    for invalid in [
        "../a.zip",
        r"..\a.zip",
        "C:abc.json",
        "x.exe",
        ".zip",
        "x\n.json",
    ] {
        assert!(backup_extension(invalid, 1).is_err());
    }
    assert!(backup_extension("a.zip", 0).is_err());
    assert!(backup_extension("a.zip", MAX_TOTAL + 1).is_err());
    let dir = tempfile::tempdir().unwrap();
    assert!(Writer::create(dir.path().join("b.json"), "zip", 1).is_err());
}

#[test]
fn external_links_must_be_https_without_credentials() {
    assert!(external_url("https://example.org/study?a=1&b=2#note").is_ok());
    for denied in [
        "http://example.org",
        "file:///a",
        "javascript:void(0)",
        "https://user:pass@example.org",
        "https://example.org\n",
    ] {
        assert!(external_url(denied).is_err());
    }
    assert!(external_url(&format!("https://example.org/{}", "x".repeat(4096))).is_err());
}
