"""The files tree in a fixed number of queries, however many folders it holds or how deep."""

from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

from sqlalchemy import BigInteger, Uuid, any_, cast, func, literal, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.permissions.queries import ContentAccessQuery
from uniffy.core.models.files.file import File
from uniffy.core.models.files.folder import Folder
from uniffy.core.types import AccessMode, ContentType

_UUID_ARRAY = ARRAY(Uuid())


@dataclass(slots=True)
class FolderBranch:
    folder: Folder
    access_mode: AccessMode
    # A visible folder under a parent the viewer cannot see is shown as a root
    # without its parent id, which would leak the hidden folder.
    present_as_root: bool = False
    file_count: int = 0
    # Its own files plus those of every visible descendant folder.
    size_bytes: int = 0
    folders: list[FolderBranch] = field(default_factory=list)

    @property
    def child_count(self) -> int:
        return len(self.folders) + self.file_count


def link_branches(
    branches: dict[UUID, FolderBranch],
    root_folder_id: UUID | None,
    *,
    graft_hidden_parents: bool,
) -> list[FolderBranch]:
    """Hang every branch under its parent and return the roots, keeping the folders' order."""
    children: defaultdict[UUID | None, list[FolderBranch]] = defaultdict(list)
    for branch in branches.values():
        children[branch.folder.parent_id].append(branch)
    for branch in branches.values():
        branch.folders = children.get(branch.folder.id, [])

    roots = list(children.get(root_folder_id, ()))
    if graft_hidden_parents:
        for branch in branches.values():
            parent_id = branch.folder.parent_id
            if parent_id is not None and parent_id not in branches:
                branch.present_as_root = True
                roots.append(branch)
    return roots


def walk(roots: list[FolderBranch]) -> list[FolderBranch]:
    """Every branch below ``roots``, each one ahead of its children, without recursion.

    A folder has one parent, so each branch is met once; a parent cycle is never reached.
    """
    reached: list[FolderBranch] = []
    pending = list(reversed(roots))
    while pending:
        branch = pending.pop()
        reached.append(branch)
        pending.extend(reversed(branch.folders))
    return reached


def roll_up_totals(
    reached: list[FolderBranch],
    totals: dict[UUID, tuple[int, int]],
) -> None:
    """Each branch's own file count and size, then sizes summed up the tree."""
    for branch in reversed(reached):
        branch.file_count, own_size = totals.get(branch.folder.id, (0, 0))
        branch.size_bytes = own_size + sum(child.size_bytes for child in branch.folders)


class FolderTreeReader:
    """Access is per row and not inherited, so folders are fetched flat and linked in memory.

    A recursive query would cut every visible subtree under a hidden parent.
    """

    def __init__(self, session: AsyncSession) -> None:
        self.session = session
        # Shared by both content types so the caller's membership is read once.
        self.access_query = ContentAccessQuery(session)

    async def read(
        self,
        user_id: UUID,
        organization_id: UUID,
        *,
        root_folder_id: UUID | None = None,
        personal_only: bool = False,
    ) -> list[FolderBranch]:
        branches = {
            folder.id: FolderBranch(folder, mode)
            for folder, mode in await self._folders(user_id, organization_id, personal_only)
        }
        roots = link_branches(
            branches,
            root_folder_id,
            graft_hidden_parents=root_folder_id is None and not personal_only,
        )
        reached = walk(roots)
        folder_ids = [branch.folder.id for branch in reached]

        file_scope = await self._file_scope(user_id, organization_id, personal_only)
        totals = await self._file_totals(file_scope, folder_ids) if folder_ids else {}
        roll_up_totals(reached, totals)
        return roots

    async def _folders(
        self,
        user_id: UUID,
        organization_id: UUID,
        personal_only: bool,
    ) -> list[tuple[Folder, AccessMode]]:
        access = await self.access_query.build_accessible_filter(
            user_id=user_id,
            organization_id=organization_id,
            content_type=ContentType.FOLDER,
            content_id_column=Folder.id,
            owner_id_column=Folder.owner_id,
            access_mode_column=Folder.access_mode,
            baseline_role_column=Folder.baseline_role,
        )
        mode = ContentAccessQuery.effective_access_mode(
            organization_id, ContentType.FOLDER, Folder.access_mode
        )
        query = (
            select(Folder, mode)
            .where(
                Folder.organization_id == organization_id,
                Folder.is_deleted == False,  # noqa: E712
                access,
            )
            .order_by(Folder.name.asc(), Folder.id.asc())
        )
        if personal_only:
            query = query.where(Folder.owner_id == user_id)
        return [(row[0], row[1]) for row in await self.session.execute(query)]

    async def _file_scope(
        self,
        user_id: UUID,
        organization_id: UUID,
        personal_only: bool,
    ) -> list[Any]:
        scope: list[Any] = [
            File.organization_id == organization_id,
            File.is_deleted == False,  # noqa: E712
            await self.access_query.build_accessible_filter(
                user_id=user_id,
                organization_id=organization_id,
                content_type=ContentType.FILE,
                content_id_column=File.id,
                owner_id_column=File.owner_id,
                access_mode_column=File.access_mode,
                baseline_role_column=File.baseline_role,
            ),
        ]
        # The personal tree holds what the caller owns, open to the org or not.
        if personal_only:
            scope.append(File.owner_id == user_id)
        return scope

    async def _file_totals(
        self,
        file_scope: list[Any],
        folder_ids: list[UUID],
    ) -> dict[UUID, tuple[int, int]]:
        query = (
            select(
                File.folder_id,
                func.count(),
                # sum(bigint) is numeric in PostgreSQL, which the proto int64 field refuses.
                cast(func.coalesce(func.sum(File.size_bytes), 0), BigInteger),
            )
            .where(*file_scope, File.folder_id == any_(literal(folder_ids, _UUID_ARRAY)))
            .group_by(File.folder_id)
        )
        return {row[0]: (row[1], row[2]) for row in await self.session.execute(query)}
