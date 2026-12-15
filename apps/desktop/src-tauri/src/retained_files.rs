use super::*;

const FILES_ONLY: &str = "files_only";
const INSPECT: &str =
    "Desktop can’t confirm this recording’s details. Open the folder to check its files.";

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Inventory {
    recordings: Vec<RetainedRecording>,
    other_account: bool,
}

pub(super) fn list(
    base: &Path,
    active: Option<&Path>,
    account: &RecordingAccount,
) -> Result<Inventory, String> {
    if !base.try_exists().map_err(|error| error.to_string())? {
        return Ok(Inventory::default());
    }
    let mut recordings = Vec::new();
    let mut other_account = false;
    for entry in fs::read_dir(base).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        // A window can reload while capture is sealing a segment.
        if active == Some(&path)
            || !entry
                .file_type()
                .map_err(|error| error.to_string())?
                .is_dir()
        {
            continue;
        }
        let Ok(id) = recording_id_from_directory(&path) else {
            continue;
        };
        if !Uuid::parse_str(&id).is_ok_and(|uuid| uuid.to_string() == id) {
            continue;
        }
        if matches!(retained_manifest_path(&path).try_exists(), Ok(false))
            && !has_recording_files(&path)
        {
            continue;
        }
        let saved = read_retained_recording_manifest(&path);
        if saved
            .as_ref()
            .is_ok_and(|manifest| account.check(manifest).is_err())
        {
            other_account = true;
            continue;
        }
        let item = match saved.and_then(|manifest| repair_saved_files(&path, manifest)) {
            Ok(manifest) if actionable(&manifest.status) => describe(&path, manifest),
            _ => folder(&path, id),
        };
        recordings.push(item);
    }
    recordings.sort_by(|a, b| b.retained_at.cmp(&a.retained_at));
    Ok(Inventory {
        recordings,
        other_account,
    })
}

fn has_recording_files(path: &Path) -> bool {
    let Ok(mut entries) = fs::read_dir(path) else {
        return true;
    };
    entries.any(|entry| {
        let Ok(entry) = entry else { return true };
        let name = entry.file_name();
        let name = name.to_string_lossy();
        name == "segments" || name.ends_with(".wav") || name.ends_with(".wav.part")
    })
}

pub(super) fn recognized(status: &str) -> bool {
    actionable(status)
        || matches!(
            status,
            RETAINED_RECORDING_STATUS_RECORDING | RETAINED_RECORDING_STATUS_PENDING_UPLOAD
        )
}

fn actionable(status: &str) -> bool {
    matches!(
        status,
        RETAINED_RECORDING_STATUS_FAILED_UPLOAD
            | RETAINED_RECORDING_STATUS_UPLOADED_CLEANUP_FAILED
            | RETAINED_RECORDING_STATUS_PAUSED
    )
}

// Recheck the files when the user acts. The list may predate a damaged or missing manifest.
pub(super) fn for_action(
    path: &Path,
    account: &RecordingAccount,
) -> Result<RetainedRecordingManifest, String> {
    let manifest = read_retained_recording_manifest(path).map_err(|_| INSPECT.to_owned())?;
    account.check(&manifest)?;
    if !actionable(&manifest.status) {
        return Err(INSPECT.to_owned());
    }
    Ok(manifest)
}

fn folder(path: &Path, id: String) -> RetainedRecording {
    let modified = fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .map(|time| {
            chrono::DateTime::<Utc>::from(time).to_rfc3339_opts(SecondsFormat::Millis, true)
        });
    RetainedRecording {
        recording_id: id,
        retained_at: modified.unwrap_or_default(),
        status: FILES_ONLY.into(),
        local_path: path.display().to_string(),
        ..RetainedRecording::default()
    }
}

fn describe(path: &Path, manifest: RetainedRecordingManifest) -> RetainedRecording {
    RetainedRecording {
        sources: summarize_retained_sources(&manifest),
        error_message: retained_notice(&manifest),
        confirm_destination: manifest.account_marker.is_none(),
        recording_id: manifest.recording_id,
        started_at: manifest.started_at,
        stopped_at: manifest.stopped_at,
        retained_at: manifest.retained_at,
        title: manifest.title,
        tags: manifest.tags,
        status: manifest.status,
        local_path: path.display().to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use RecordingAccount as Account;

    fn create_folder(base: &Path) -> PathBuf {
        let folder = base.join(Uuid::new_v4().to_string());
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn write_manifest(directory: &Path, status: &str) {
        let id = recording_id_from_directory(directory).unwrap();
        let mut manifest =
            create_active_recording_manifest(&id, &now_iso(), Some("Sample".into()), vec![], &[]);
        manifest.status = status.into();
        write_retained_recording_manifest_file(directory, &manifest).unwrap();
    }

    #[test]
    fn switched_accounts_cannot_list_repair_or_act_on_a_known_draft() {
        let base = tempfile::tempdir().unwrap();
        let folder = create_folder(base.path());
        let path = retained_manifest_path(&folder);
        let owner = Account::fixture();
        write_manifest(&folder, RETAINED_RECORDING_STATUS_RECORDING);
        let mut saved = read_retained_recording_manifest(&folder).unwrap();
        saved.account_marker = Some(owner.marker(&saved.recording_id));
        write_retained_recording_manifest_file(&folder, &saved).unwrap();
        let before = fs::read(&path).unwrap();
        let mut foreign = saved.clone();
        foreign.account_marker = Some("different".into());
        write_retained_recording_manifest_file(&folder, &foreign).unwrap();
        let untouched = fs::read(&path).unwrap();
        let hidden = list(base.path(), None, &owner).unwrap();
        assert!(hidden.recordings.is_empty() && hidden.other_account);
        assert_eq!(fs::read(&path).unwrap(), untouched);
        foreign.status = RETAINED_RECORDING_STATUS_FAILED_UPLOAD.into();
        write_retained_recording_manifest_file(&folder, &foreign).unwrap();
        assert!(for_action(&folder, &owner).is_err());
        fs::write(&path, before).unwrap();
        let visible = list(base.path(), None, &owner).unwrap();
        assert!(!visible.other_account);
        assert_eq!(visible.recordings.len(), 1);
        assert!(!visible.recordings[0].confirm_destination);
        assert_eq!(
            visible.recordings[0].status,
            RETAINED_RECORDING_STATUS_FAILED_UPLOAD
        );
        assert!(!serde_json::to_string(&visible)
            .unwrap()
            .contains("accountMarker"));
        assert!(for_action(&folder, &owner).is_ok());
    }

    #[test]
    fn damaged_and_missing_details_leave_files_visible_beside_an_intact_draft() {
        let base = tempfile::tempdir().unwrap();
        let healthy = create_folder(base.path());
        write_manifest(&healthy, RETAINED_RECORDING_STATUS_PAUSED);
        let broken = create_folder(base.path());
        let malformed = b"{\"version\":2";
        fs::write(retained_manifest_path(&broken), malformed).unwrap();
        let missing = create_folder(base.path());
        let audio = missing.join("owner_mic.wav");
        fs::write(&audio, b"keep original").unwrap();
        let interrupted = create_folder(base.path());
        fs::create_dir(interrupted.join("segments")).unwrap();
        let rows = list(base.path(), None, &Account::fixture())
            .unwrap()
            .recordings;
        assert_eq!(rows.len(), 4);
        assert!(rows
            .iter()
            .any(|row| row.status == RETAINED_RECORDING_STATUS_PAUSED));
        for path in [&broken, &missing, &interrupted] {
            let id = recording_id_from_directory(path).unwrap();
            let row = rows.iter().find(|r| r.recording_id == id).unwrap();
            assert_eq!(row.status, FILES_ONLY);
            assert_eq!(row.local_path, path.display().to_string());
            assert!(row.title.is_none() && row.sources.is_empty());
            assert!(for_action(path, &Account::fixture()).is_err());
        }
        assert_eq!(fs::read(&audio).unwrap(), b"keep original");
        assert!(!retained_manifest_path(&missing).exists());
        assert_eq!(
            fs::read(retained_manifest_path(&broken)).unwrap(),
            malformed
        );
        assert!(for_action(&healthy, &Account::fixture()).is_ok());
    }

    #[test]
    fn active_empty_and_unrelated_directories_do_not_become_recovery_cards() {
        let base = tempfile::tempdir().unwrap();
        let active = create_folder(base.path());
        write_manifest(&active, RETAINED_RECORDING_STATUS_RECORDING);
        let empty = create_folder(base.path());
        fs::write(empty.join("recording-temp.tmp"), b"").unwrap();
        fs::create_dir_all(base.path().join("other/segments")).unwrap();
        let rows = list(base.path(), Some(&active), &Account::fixture())
            .unwrap()
            .recordings;
        assert!(rows.is_empty());
        assert_eq!(
            read_retained_recording_manifest(&active).unwrap().status,
            RETAINED_RECORDING_STATUS_RECORDING
        );
        assert!(for_action(&active, &Account::fixture()).is_err());
    }

    #[test]
    fn an_unrecognized_or_replaced_manifest_never_offers_writes() {
        let base = tempfile::tempdir().unwrap();
        let folder = create_folder(base.path());
        let metadata = retained_manifest_path(&folder);
        write_manifest(&folder, RETAINED_RECORDING_STATUS_FAILED_UPLOAD);
        assert!(for_action(&folder, &Account::fixture()).is_ok());
        let original = fs::read(&metadata).unwrap();
        for field in ["recordingId", "version", "status"] {
            let mut updated: serde_json::Value = serde_json::from_slice(&original).unwrap();
            updated[field] = match field {
                "version" => serde_json::json!(999),
                "recordingId" => serde_json::json!(Uuid::new_v4().to_string()),
                _ => serde_json::json!("later_format"),
            };
            let bytes = serde_json::to_vec(&updated).unwrap();
            fs::write(&metadata, &bytes).unwrap();
            let rows = list(base.path(), None, &Account::fixture())
                .unwrap()
                .recordings;
            assert_eq!(rows[0].status, FILES_ONLY);
            assert!(for_action(&folder, &Account::fixture()).is_err());
            assert_eq!(fs::read(&metadata).unwrap(), bytes);
        }
    }
}
