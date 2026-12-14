"""Rows of the files scale lab, drawn from one seeded random generator."""

import math
import random
from datetime import datetime, timedelta
from itertools import accumulate
from typing import Any
from uuid import UUID

from uniffy.core.models.files.file import (
    ExtractionStatus,
    PlaybackStatus,
    ThumbnailStatus,
    TranscodeStatus,
)
from uniffy.core.types import AccessMode, ContentRole, ContentType, SubjectType, generate_id
from uniffy.domains.tags.reader import SOURCE_MANUAL

# Marks seeded files, so a reset leaves anything uploaded into the lab alone.
LAB_BUCKET = "files-scale-lab"
FOLDER_ROOTS = 10
# Children of each folder per level: 10, 50, 200 and 800 folders, four levels deep.
FOLDER_FANOUT = (5, 4, 4)
HISTORY = timedelta(days=730)

type Row = dict[str, Any]
type Policy = tuple[int, AccessMode | None, ContentRole | None]

# (weight, access mode, baseline role); a NULL mode inherits the organization default.
_FILE_POLICIES: tuple[Policy, ...] = (
    (30, None, None),
    (25, AccessMode.OWNER_ONLY, None),
    (15, AccessMode.OPEN_TO_ORG, ContentRole.VIEWER),
    (6, AccessMode.OPEN_TO_ORG, ContentRole.EDITOR),
    (9, AccessMode.OPEN_TO_ORG, None),
    (15, AccessMode.EXPLICIT_MEMBERS, None),
)
_FOLDER_POLICIES: tuple[Policy, ...] = (
    (10, None, None),
    (25, AccessMode.OWNER_ONLY, None),
    (35, AccessMode.OPEN_TO_ORG, ContentRole.VIEWER),
    (10, AccessMode.OPEN_TO_ORG, ContentRole.EDITOR),
    (10, AccessMode.OPEN_TO_ORG, None),
    (10, AccessMode.EXPLICIT_MEMBERS, None),
)
_PRIVATE_MODES = (AccessMode.OWNER_ONLY, AccessMode.EXPLICIT_MEMBERS)
# (weight, extension, MIME type, smallest bytes, largest bytes)
_KINDS = (
    (14, "pdf", "application/pdf", 20_000, 40_000_000),
    (8, "doc", "application/msword", 10_000, 15_000_000),
    (5, "xls", "application/vnd.ms-excel", 8_000, 30_000_000),
    (3, "ppt", "application/vnd.ms-powerpoint", 200_000, 120_000_000),
    (5, "txt", "text/plain", 100, 500_000),
    (4, "md", "text/markdown", 100, 200_000),
    (4, "csv", "text/csv", 500, 80_000_000),
    (16, "jpg", "image/jpeg", 40_000, 12_000_000),
    (10, "png", "image/png", 5_000, 8_000_000),
    (2, "gif", "image/gif", 5_000, 6_000_000),
    (6, "mp4", "video/mp4", 2_000_000, 2_000_000_000),
    (2, "mov", "video/quicktime", 5_000_000, 3_000_000_000),
    (5, "mp3", "audio/mpeg", 1_000_000, 60_000_000),
    (2, "wav", "audio/wav", 2_000_000, 300_000_000),
    (5, "zip", "application/zip", 50_000, 1_500_000_000),
    (2, "gz", "application/gzip", 50_000, 900_000_000),
    (7, "json", "application/json", 200, 5_000_000),
)
_WORDS = ("budget", "contract", "design", "invoice", "minutes", "plan", "report", "review", "scan")
# Names many people pick, so name sorts meet long runs of ties.
_COMMON_NAMES = ("Untitled", "image", "Scan", "export", "Document")


def word(rng: random.Random) -> str:
    return rng.choice(_WORDS).capitalize()


def _pick_policy(
    rng: random.Random, policies: tuple[Policy, ...]
) -> tuple[AccessMode | None, ContentRole | None]:
    _, mode, baseline = rng.choices(policies, weights=[policy[0] for policy in policies])[0]
    return mode, baseline


def _log_uniform(rng: random.Random, low: int, high: int) -> int:
    return int(math.exp(rng.uniform(math.log(low), math.log(high))))


def folder_rows(
    rng: random.Random,
    organization_id: UUID,
    owners: tuple[list[UUID], list[int]],
    now: datetime,
) -> list[Row]:
    """Folders parent first, so one batched insert satisfies the parent key."""
    owner_ids, owner_weights = owners
    rows: list[Row] = []
    parents: list[UUID | None] = [None]
    for fanout in (FOLDER_ROOTS, *FOLDER_FANOUT):
        children: list[UUID | None] = []
        for parent_id in parents:
            for _ in range(fanout):
                mode, baseline = _pick_policy(rng, _FOLDER_POLICIES)
                created = now - HISTORY * rng.random()
                folder_id = generate_id()
                rows.append({
                    "id": folder_id,
                    "organization_id": organization_id,
                    "owner_id": rng.choices(owner_ids, weights=owner_weights)[0],
                    "access_mode": mode,
                    "baseline_role": baseline,
                    "name": f"{word(rng)} {rng.randrange(1, 1000)}",
                    "parent_id": parent_id,
                    "is_system": False,
                    "is_org_attachments": False,
                    "is_deleted": False,
                    "created_at": created,
                    "updated_at": created,
                })
                children.append(folder_id)
        parents = children
    return rows


def file_rows(
    rng: random.Random,
    organization_id: UUID,
    owners: tuple[list[UUID], list[int]],
    folder_ids: list[UUID],
    file_count: int,
    now: datetime,
) -> list[Row]:
    """Files in creation order, as uploads would have written them to the heap."""
    owner_ids, owner_weights = owners
    # A few folders hold thousands of files and most hold a handful.
    shuffled = rng.sample(folder_ids, len(folder_ids))
    folder_weights = list(accumulate(1 / (rank**0.8) for rank in range(1, len(shuffled) + 1)))
    placements = rng.choices(shuffled, cum_weights=folder_weights, k=file_count)
    file_owners = rng.choices(owner_ids, weights=owner_weights, k=file_count)
    kinds = rng.choices(_KINDS, weights=[kind[0] for kind in _KINDS], k=file_count)

    created_times = sorted(now - HISTORY * rng.random() for _ in range(file_count))
    rows: list[Row] = []
    for index, created in enumerate(created_times):
        # Batch uploads land in the same instant.
        if index and rng.random() < 0.08:
            created = rows[-1]["created_at"]
        updated = created if rng.random() < 0.45 else created + (now - created) * rng.random() ** 3
        _, extension, mime_type, low, high = kinds[index]
        if rng.random() < 0.05:
            stem = rng.choice(_COMMON_NAMES)
        else:
            stem = f"{word(rng)} {rng.choice(_WORDS)} {rng.randrange(10_000)}"
        filename = f"{stem}.{extension.upper() if rng.random() < 0.05 else extension}"
        mode, baseline = _pick_policy(rng, _FILE_POLICIES)
        deleted = rng.random() < 0.02
        file_id = generate_id()
        rows.append({
            "id": file_id,
            "organization_id": organization_id,
            "owner_id": file_owners[index],
            "access_mode": mode,
            "baseline_role": baseline,
            "filename": filename,
            "original_filename": filename,
            "mime_type": mime_type,
            "size_bytes": 1_048_576 if rng.random() < 0.03 else _log_uniform(rng, low, high),
            "storage_key": f"{organization_id}/{LAB_BUCKET}/{file_id}",
            "storage_bucket": LAB_BUCKET,
            "folder_id": None if rng.random() < 0.05 else placements[index],
            "version": 1,
            "extraction_status": ExtractionStatus.SKIPPED,
            "thumbnail_status": ThumbnailStatus.SKIPPED,
            "transcode_status": TranscodeStatus.NOT_NEEDED,
            "playback_status": PlaybackStatus.NOT_NEEDED,
            "playback_attempts": 0,
            "is_deleted": deleted,
            "deleted_at": updated if deleted else None,
            "created_at": created,
            "updated_at": updated,
        })
    return rows


def tag_assignment_rows(rng: random.Random, tag_ids: list[UUID], files: list[Row]) -> list[Row]:
    # Tag use falls off steeply: a few tags are on thousands of files, most on a few dozen.
    tag_weights = list(accumulate(1 / rank for rank in range(1, len(tag_ids) + 1)))
    rows: list[Row] = []
    for file in files:
        wanted = rng.choices((0, 1, 2, 3), weights=(50, 25, 15, 10))[0]
        chosen: set[UUID] = set()
        while len(chosen) < wanted:
            chosen.add(rng.choices(tag_ids, cum_weights=tag_weights)[0])
        rows.extend(
            {
                "tag_id": tag_id,
                "content_urn": f"urn:uniffy:content:{ContentType.FILE.value}:{file['id']}",
                "content_type": ContentType.FILE.value,
                "sources": [SOURCE_MANUAL],
                "assigned_by": file["owner_id"],
                "assigned_at": file["created_at"],
            }
            for tag_id in sorted(chosen)
        )
    return rows


def grant_rows(
    rng: random.Random,
    member_id: UUID,
    group_id: UUID,
    files: list[Row],
    folders: list[Row],
    now: datetime,
) -> list[Row]:
    """Direct and group grants for one member, a few of them lapsed, and a few BLOCKED denials."""
    others_files = [row for row in files if row["owner_id"] != member_id]
    private_files = [row for row in others_files if row["access_mode"] in _PRIVATE_MODES]
    open_files = [row for row in others_files if row["access_mode"] not in _PRIVATE_MODES]
    private_folders = [
        row
        for row in folders
        if row["owner_id"] != member_id and row["access_mode"] in _PRIVATE_MODES
    ]
    rows: list[Row] = []

    def grant(
        row: Row,
        content_type: ContentType,
        subject_type: SubjectType,
        role: ContentRole,
        expires_at: datetime | None = None,
    ) -> None:
        rows.append({
            "id": generate_id(),
            "organization_id": row["organization_id"],
            "content_type": content_type,
            "content_id": row["id"],
            "subject_type": subject_type,
            "subject_id": member_id if subject_type == SubjectType.USER else group_id,
            "role": role,
            "added_by_user_id": row["owner_id"],
            "added_at": now,
            "updated_at": now,
            "expires_at": expires_at,
        })

    granted_files = rng.sample(private_files, 350)
    for index, row in enumerate(granted_files[:200]):
        lapsed = now - timedelta(days=1) if index % 10 == 0 else None
        grant(row, ContentType.FILE, SubjectType.USER, ContentRole.VIEWER, lapsed)
    for row in granted_files[200:]:
        grant(row, ContentType.FILE, SubjectType.GROUP, ContentRole.EDITOR)
    for row in rng.sample(open_files, 20):
        grant(row, ContentType.FILE, SubjectType.USER, ContentRole.BLOCKED)
    granted_folders = rng.sample(private_folders, 30)
    for row in granted_folders[:20]:
        grant(row, ContentType.FOLDER, SubjectType.USER, ContentRole.VIEWER)
    for row in granted_folders[20:]:
        grant(row, ContentType.FOLDER, SubjectType.GROUP, ContentRole.VIEWER)
    return rows
