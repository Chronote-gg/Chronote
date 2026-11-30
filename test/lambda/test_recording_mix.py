"""Run with python -m unittest discover -s test/lambda after building the package."""

import importlib.util
import io
import json
import os
import shutil
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location(
    "renderer", ROOT / "lambda/recording-mix/handler.py"
)
renderer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(renderer)


class Objects:
    def __init__(self):
        self.data = {}

    def put_object(self, Bucket, Key, Body, ContentType, IfNoneMatch):
        assert IfNoneMatch == "*"
        if Key in self.data:
            error = RuntimeError("already stored")
            error.response = {"ResponseMetadata": {"HTTPStatusCode": 412}}
            raise error
        self.data[Key] = Body.read()

    def get_object(self, Bucket, Key):
        data = self.data[Key]
        return {"Body": io.BytesIO(data), "ContentLength": len(data)}


class RecordingMix(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = Path(self.tmp.name)
        if os.name == "posix":
            self.ffmpeg = self.folder / "ffmpeg"
            with zipfile.ZipFile(ROOT / "_infra/recording-mix.zip") as archive:
                self.ffmpeg.write_bytes(archive.read("ffmpeg"))
            self.ffmpeg.chmod(0o755)
        else:
            self.ffmpeg = shutil.which("ffmpeg")
        self.s3 = Objects()
        capture = {
            "guildId": "1",
            "channelId": "2",
            "meetingId": "3",
            "reservedAt": "2026-01-01T00:00:00.000Z",
            "executionVersion": 1,
            "ownerInstanceId": "worker",
        }
        folder = "1/2_3_2026-01-01T00-00-00.000Z/"
        self.prefix = folder + "checkpoints/v1/1-worker/"
        self.pointer = {"capture": capture, "artifactFolder": folder, "revision": 1}
        self.manifest = {
            **self.pointer,
            "schemaVersion": 1,
            "captureState": {"kind": "complete", "endedAt": "end"},
            "artifacts": [],
        }
        self.event = {
            "mode": "live",
            "endedAt": "end",
            "checkpoint": self.pointer,
            "omittedAudio": [],
        }
        self.reference = []
        for i, start in enumerate([0, 350]):
            speaker = "user:" + str(i)
            data = (1000 + i).to_bytes(2, "little") * 9600
            digest = renderer.sha(data)
            key = self.prefix + f"audio/user%3A{i}/0-{digest}"
            self.s3.data[key] = data
            self.manifest["artifacts"].append(
                {
                    "kind": "audio",
                    "sequence": 0,
                    "sourceId": speaker,
                    "object": {
                        "key": key,
                        "checksumSha256": digest,
                        "byteLength": len(data),
                    },
                    "format": {
                        "encoding": "pcm_s16le",
                        "sampleRate": 48000,
                        "channels": 2,
                    },
                    "coverage": {
                        "kind": "known",
                        "intervals": [
                            {
                                "sourceId": speaker,
                                "startOffsetMs": start,
                                "durationMs": 100,
                            }
                        ],
                    },
                }
            )
            path = self.folder / str(i)
            path.write_bytes(bytes(start * 192) + data)
            self.reference.append(path)
        self.save_manifest()

    def save_manifest(self):
        data = json.dumps(self.manifest).encode()
        digest = renderer.sha(data)
        key = self.prefix + f"manifests/1-{digest}.json"
        self.s3.data[key] = data
        self.pointer["manifest"] = {
            "key": key,
            "checksumSha256": digest,
            "byteLength": len(data),
        }

    def render(self):
        return renderer.render(self.event, self.s3, "synthetic", self.ffmpeg, 30)["key"]

    def test_recording_matches_dense_reference_and_retries(self):
        key = self.render()
        self.assertEqual(key, self.render())
        cmd = [str(self.ffmpeg), "-v", "error"]
        for f in self.reference:
            cmd += ["-f", "s16le", "-ar", "48000", "-ac", "2", "-i", str(f)]
        expected = self.folder / "reference.mp3"
        subprocess.run(
            cmd
            + [
                "-filter_complex",
                "[0:a][1:a]amix=inputs=2:dropout_transition=0:normalize=0[m]",
                "-map",
                "[m]",
                "-c:a",
                "libmp3lame",
                "-b:a",
                "128k",
                "-ar",
                "48000",
                "-ac",
                "2",
                str(expected),
            ],
            check=True,
        )
        self.assertEqual(self.s3.data[key], expected.read_bytes())

    def test_corrupt_piece_publishes_nothing(self):
        self.s3.data[self.manifest["artifacts"][0]["object"]["key"]] = bytes(19200)
        with self.assertRaises(ValueError):
            self.render()
        self.assertFalse(any("/renders/" in key for key in self.s3.data))

    def test_missing_tail_is_refused_and_recovery_selection_is_distinct(self):
        full = self.render()
        self.event["endedAt"] = "different"
        with self.assertRaises(ValueError):
            self.render()
        self.event.update(mode="recovery", omittedAudio=[1])
        self.assertNotEqual(full, self.render())
