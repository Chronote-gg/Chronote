"""Render verified checkpoint audio. The finish owner publishes the resulting key."""

import hashlib
import json
import math
import os
import re
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import quote


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encode(source):
    return quote(source, safe="~()*!.'-")


def verified(s3, bucket, ref, limit):
    length = ref["byteLength"]
    if not 0 < length <= limit:
        raise ValueError("Invalid checkpoint object length")
    response = s3.get_object(Bucket=bucket, Key=ref["key"])
    with response["Body"] as stream:
        if response["ContentLength"] != length:
            raise ValueError("Checkpoint length mismatch")
        data = stream.read(length + 1)
    if len(data) != length or sha(data) != ref["checksumSha256"]:
        raise ValueError("Checkpoint digest mismatch")
    return data


def render(event, s3, bucket, ffmpeg, timeout):
    pointer = event["checkpoint"]
    ref = pointer["manifest"]
    capture = pointer["capture"]
    folder = pointer["artifactFolder"]
    configured = os.environ.get("TRANSCRIPTS_PREFIX", "")
    expected_folder = configured.removesuffix("/") + "/" if configured else ""
    expected_folder += f"{capture['guildId']}/{capture['channelId']}_{capture['meetingId']}_{capture['reservedAt'].replace(':', '-')}/"
    if folder != expected_folder:
        raise ValueError("Unbound artifact folder")
    prefix = f"{folder}checkpoints/v1/{capture['executionVersion']}-{encode(capture['ownerInstanceId'])}/"
    digest = ref["checksumSha256"]
    if (
        not re.fullmatch("[0-9a-f]{64}", digest)
        or ref["key"] != f"{prefix}manifests/{pointer['revision']}-{digest}.json"
    ):
        raise ValueError("Unbound manifest")
    manifest = json.loads(verified(s3, bucket, ref, 64 * 1024**2))
    if (
        manifest["capture"] != capture
        or manifest["schemaVersion"] != 1
        or manifest["artifactFolder"] != folder
        or manifest["revision"] != pointer["revision"]
    ):
        raise ValueError("Manifest identity mismatch")
    omit = event["omittedAudio"]
    artifacts = [a for a in manifest["artifacts"] if a["kind"] == "audio"]
    if omit != sorted(set(omit)) or any(
        type(i) is not int or not 0 <= i < len(artifacts) for i in omit
    ):
        raise ValueError("Invalid recovery selection")
    if event["mode"] == "live":
        if (
            omit
            or manifest["captureState"]["kind"] != "complete"
            or manifest["captureState"]["endedAt"] != event["endedAt"]
        ):
            raise ValueError("Incomplete final checkpoint")
    elif event["mode"] != "recovery":
        raise ValueError("Unknown render mode")
    selection = sha(",".join(map(str, omit)).encode())
    key = f"{folder}renders/{digest}-{selection}.mp3"
    with tempfile.TemporaryDirectory() as directory:
        tracks = {}
        seen = set()
        excluded = set(omit)
        ordered = sorted(
            (a for i, a in enumerate(artifacts) if i not in excluded),
            key=lambda a: (a["sourceId"], a["sequence"]),
        )
        for a in ordered:
            source = a["sourceId"]
            obj = a["object"]
            identity = (source, a["sequence"])
            if (
                identity in seen
                or obj["key"]
                != f"{prefix}audio/{encode(source)}/{a['sequence']}-{obj['checksumSha256']}"
                or a["format"]
                != {"encoding": "pcm_s16le", "channels": 2, "sampleRate": 48000}
                or a["coverage"]["kind"] != "known"
            ):
                raise ValueError("Invalid PCM reference")
            seen.add(identity)
            data = memoryview(verified(s3, bucket, obj, 64 * 1024**2))
            path = tracks.setdefault(source, Path(directory) / sha(source.encode()))
            cursor = 0
            with path.open("r+b" if path.exists() else "w+b") as out:
                end = out.seek(0, 2)
                for interval in a["coverage"]["intervals"]:
                    pos = math.floor(interval["startOffsetMs"] * 48 + 0.5) * 4
                    size = math.floor(interval["durationMs"] * 48 + 0.5) * 4
                    if (
                        interval["sourceId"] != source
                        or pos < end
                        or size <= 0
                        or cursor + size > len(data)
                        or pos + size > 2 * 3600 * 192000
                    ):
                        raise ValueError("Invalid PCM interval")
                    out.seek(pos)
                    out.write(data[cursor : cursor + size])
                    end = pos + size
                    cursor += size
                if cursor != len(data):
                    raise ValueError("PCM coverage mismatch")
        if not tracks:
            raise ValueError("No audio tracks")
        output = Path(directory) / "mix.mp3"
        cmd = [ffmpeg, "-nostdin", "-v", "error"]
        for path in tracks.values():
            cmd += ["-f", "s16le", "-ar", "48000", "-ac", "2", "-i", str(path)]
        if len(tracks) > 1:
            inputs = "".join(f"[{i}:a]" for i in range(len(tracks)))
            cmd += [
                "-filter_complex",
                f"{inputs}amix=inputs={len(tracks)}:dropout_transition=0:normalize=0[m]",
                "-map",
                "[m]",
            ]
        subprocess.run(
            cmd
            + [
                "-c:a",
                "libmp3lame",
                "-b:a",
                "128k",
                "-ar",
                "48000",
                "-ac",
                "2",
                str(output),
            ],
            check=True,
            timeout=timeout,
        )
        with output.open("rb") as mp3:
            try:
                s3.put_object(
                    Bucket=bucket,
                    Key=key,
                    Body=mp3,
                    ContentType="audio/mpeg",
                    IfNoneMatch="*",
                )
            except Exception as error:
                if (
                    getattr(error, "response", {})
                    .get("ResponseMetadata", {})
                    .get("HTTPStatusCode")
                    != 412
                ):
                    raise
    return {"key": key}


def handler(event, context):
    import boto3

    return render(
        event,
        boto3.client("s3"),
        os.environ["TRANSCRIPTS_BUCKET"],
        str(Path(__file__).with_name("ffmpeg")),
        max(1, context.get_remaining_time_in_millis() // 1000 - 10),
    )
