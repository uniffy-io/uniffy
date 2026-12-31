"""Finite resource budgets for media processing."""

from dataclasses import dataclass

from uniffy.core import env


@dataclass(frozen=True)
class MediaSettings:
    enabled: bool = True
    max_concurrent: int = 1
    max_source_bytes: int = 8 * 1024**3
    max_output_bytes: int = 4 * 1024**3
    max_duration_seconds: int = 7200
    timeout_floor: int = 1800
    threads: int = 2
    scratch_directory: str | None = None
    scratch_max_bytes: int = 16 * 1024**3

    @property
    def job_timeout(self) -> int:
        return max(self.timeout_floor, self.max_duration_seconds * 4) + 600

    @classmethod
    def from_env(cls) -> MediaSettings:
        concurrency = max(1, env.integer("UNIFFY_TRANSCODE_MAX_CONCURRENT", 1))
        media_capacity = max(1, env.integer("UNIFFY_WORKER_MEDIA_MAX_JOBS", 2))
        return cls(
            enabled=env.flag("UNIFFY_MEDIA_RENDITIONS_ENABLED", True),
            max_concurrent=min(concurrency, media_capacity),
            max_source_bytes=max(1, env.integer("UNIFFY_TRANSCODE_MAX_SOURCE_BYTES", 8 * 1024**3)),
            max_output_bytes=max(1, env.integer("UNIFFY_TRANSCODE_MAX_OUTPUT_BYTES", 4 * 1024**3)),
            max_duration_seconds=max(1, env.integer("UNIFFY_TRANSCODE_MAX_DURATION_SECONDS", 7200)),
            timeout_floor=max(1, env.integer("UNIFFY_TRANSCODE_FFMPEG_TIMEOUT_SECONDS", 1800)),
            threads=max(1, env.integer("UNIFFY_TRANSCODE_THREADS", 2)),
            scratch_directory=env.optional("UNIFFY_MEDIA_SCRATCH_DIRECTORY"),
            scratch_max_bytes=max(1, env.integer("UNIFFY_MEDIA_SCRATCH_MAX_BYTES", 16 * 1024**3)),
        )


MEDIA_SETTINGS = MediaSettings.from_env()
