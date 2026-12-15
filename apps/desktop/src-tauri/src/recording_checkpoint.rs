use super::*;
use std::io::{self, Seek};

// A closed device can leave a WAV with more bytes than its last header update.
// Only the complete samples the capture writer committed are safe to retry.
fn checkpoint(file: &mut fs::File, remaining_millis: u64) -> Option<(u64, u64)> {
    let reader = hound::WavReader::new((&mut *file).take(4096)).ok()?;
    let spec = reader.spec();
    if spec.channels != 1
        || spec.sample_rate != 48_000
        || spec.bits_per_sample != 32
        || spec.sample_format != hound::SampleFormat::Float
        || reader.duration() == 0
    {
        return None;
    }
    let frames = u64::from(reader.duration());
    let duration = (frames * 1000 / u64::from(spec.sample_rate)).max(1);
    let bytes = file.stream_position().ok()? + frames * 4;
    (duration <= remaining_millis && bytes <= file.metadata().ok()?.len())
        .then_some((bytes, duration))
}

fn save_checkpoint(file: &mut fs::File, output: &Path, bytes: u64) -> io::Result<()> {
    let temp = output.with_extension(format!("{}.tmp", Uuid::new_v4()));
    let mut copy = fs::File::create_new(&temp)?;
    let write = || -> io::Result<()> {
        file.rewind()?;
        if io::copy(&mut file.take(bytes), &mut copy)? != bytes {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        copy.sync_all()?;
        drop(copy);
        fs::rename(&temp, output)
    };
    write().inspect_err(|_| {
        let _ = fs::remove_file(&temp);
    })
}

fn source_progress(manifest: &RetainedRecordingManifest, source: &str) -> Option<(u32, u64)> {
    let mut sequence = 0;
    let mut duration = 0_u64;
    for segment in manifest.segments.iter().filter(|s| s.source_id == source) {
        sequence = sequence.max(segment.sequence.checked_add(1)?);
        duration = duration.checked_add(segment.duration_millis)?;
    }
    (duration < RECORDING_SOURCE_MAX_MILLIS).then_some((sequence, duration))
}

pub(super) fn recover(
    directory: &Path,
    source: &str,
    manifest: &RetainedRecordingManifest,
) -> Option<RetainedRecordingSegment> {
    if !matches!(source, "owner_mic" | "system_output") {
        return None;
    }
    let (sequence, elapsed) = source_progress(manifest, source)?;
    let folder = directory.join("segments").join(source);
    let name = format!("{source}-{sequence:06}.wav");
    let part = folder.join(format!("{name}.part"));
    let output = folder.join(&name);
    if output.try_exists().ok()? || !fs::symlink_metadata(&part).ok()?.is_file() {
        return None;
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0);
    }
    let mut file = options.open(&part).ok()?;
    let (bytes, duration) = checkpoint(&mut file, RECORDING_SOURCE_MAX_MILLIS - elapsed)?;
    let first = chrono::DateTime::parse_from_rfc3339(&manifest.started_at)
        .ok()?
        .with_timezone(&Utc);
    let start = first.checked_add_signed(chrono::Duration::milliseconds(elapsed as i64))?;
    let end = start.checked_add_signed(chrono::Duration::milliseconds(duration as i64))?;
    save_checkpoint(&mut file, &output, bytes).ok()?;
    Some(RetainedRecordingSegment {
        source_id: source.to_string(),
        sequence,
        content_type: "audio/wav".to_string(),
        file_name: relative_recording_file_name(directory, &output).ok()?,
        file_size: bytes,
        checksum_sha256: sha256_file(&output).ok()?,
        duration_millis: duration,
        started_at: start.to_rfc3339_opts(SecondsFormat::Millis, true),
        ended_at: end.to_rfc3339_opts(SecondsFormat::Millis, true),
        status: RECORDING_SEGMENT_STATUS_SEALED.into(),
        source_s3_key: None,
        error_message: None,
    })
}

// A successful upload must not delete a damaged part we could not include.
pub(super) fn has_unrecovered_audio(directory: &Path) -> bool {
    for source in ["owner_mic", "system_output"] {
        let folder = directory.join("segments").join(source);
        let entries = match fs::read_dir(folder) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => return true,
        };
        for entry in entries {
            let Ok(entry) = entry else { return true };
            let part = entry.path();
            if part.extension().and_then(|ext| ext.to_str()) == Some("part")
                && !part.with_extension("").is_file()
            {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use hound::{SampleFormat, WavSpec, WavWriter};

    struct Recording {
        dir: PathBuf,
        part: PathBuf,
    }

    impl Recording {
        fn new(status: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("chronote-checkpoint-{}", Uuid::new_v4()));
            let folder = dir.join("segments/owner_mic");
            fs::create_dir_all(&folder).unwrap();
            let part = folder.join("owner_mic-000000.wav.part");
            let mut manifest = create_active_recording_manifest(
                &recording_id_from_directory(&dir).unwrap(),
                "2026-12-14T12:00:00.000Z",
                None,
                vec![],
                &[RecordingSourceDefinition {
                    source_id: "owner_mic".into(),
                    kind: "owner_mic".into(),
                    label: "Me".into(),
                }],
            );
            manifest.status = status.to_string();
            write_retained_recording_manifest_file(&dir, &manifest).unwrap();
            let mut writer = WavWriter::create(
                &part,
                WavSpec {
                    channels: 1,
                    sample_rate: 48_000,
                    bits_per_sample: 32,
                    sample_format: SampleFormat::Float,
                },
            )
            .unwrap();
            for _ in 0..4800 {
                writer.write_sample(0.25_f32).unwrap();
            }
            writer.finalize().unwrap();
            Self { dir, part }
        }
        fn reopen(&self) -> RetainedRecordingManifest {
            repair_retained_recording_manifest(&self.dir).unwrap()
        }
    }

    impl Drop for Recording {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn before_first_rotation_recovers_only_committed_samples_once() {
        let recording = Recording::new(RETAINED_RECORDING_STATUS_RECORDING);
        let complete = fs::read(&recording.part).unwrap();
        let mut original = complete.clone();
        original.extend_from_slice(&[1, 2, 3, 4, 5, 6]);
        fs::write(&recording.part, &original).unwrap();
        let recovered = recording.reopen();
        assert_eq!(recovered.status, RETAINED_RECORDING_STATUS_FAILED_UPLOAD);
        assert_eq!(recovered.segments.len(), 1);
        let segment = &recovered.segments[0];
        assert_eq!(segment.sequence, 0);
        assert_eq!(segment.duration_millis, 100);
        assert_eq!(segment.ended_at, "2026-12-14T12:00:00.100Z");
        let saved = recording.dir.join(&segment.file_name);
        assert_eq!(fs::read(&saved).unwrap(), complete);
        assert_eq!(sha256_file(&saved).unwrap(), segment.checksum_sha256);
        assert_eq!(recording.reopen().segments.len(), 1);
        assert!(!has_unrecovered_audio(&recording.dir));
        assert_eq!(fs::read(&recording.part).unwrap(), original);
    }

    #[test]
    fn skips_truncated_or_unreadable_parts_and_preserves_the_original() {
        for malformed in [false, true] {
            let recording = Recording::new(RETAINED_RECORDING_STATUS_RECORDING);
            let mut bytes = fs::read(&recording.part).unwrap();
            if malformed {
                bytes[0] = 0;
            } else {
                bytes.truncate(bytes.len() - 4);
            }
            fs::write(&recording.part, &bytes).unwrap();
            assert!(recording.reopen().segments.is_empty());
            assert_eq!(fs::read(&recording.part).unwrap(), bytes);
            assert!(!recording.part.with_extension("").exists());
            assert!(has_unrecovered_audio(&recording.dir));
        }
    }

    #[test]
    fn an_interrupted_recording_cannot_extend_a_source_past_its_limit() {
        let recording = Recording::new(RETAINED_RECORDING_STATUS_RECORDING);
        let mut file = fs::File::open(&recording.part).unwrap();
        assert_eq!(checkpoint(&mut file, 99), None);
        file.rewind().unwrap();
        assert_eq!(checkpoint(&mut file, 100).unwrap().1, 100);
    }

    #[test]
    fn paused_and_confirmed_files_do_not_gain_partial_segments() {
        for status in [
            RETAINED_RECORDING_STATUS_PAUSED,
            RETAINED_RECORDING_STATUS_UPLOADED_CLEANUP_FAILED,
        ] {
            let recording = Recording::new(status);
            let saved = recording.reopen();
            assert_eq!(saved.status, status);
            assert!(saved.segments.is_empty());
            assert!(recording.part.exists());
        }
    }
}
