"""Read-only notes RPC handlers."""

from uuid import UUID

from connectrpc.code import Code
from connectrpc.errors import ConnectError
from connectrpc.request import RequestContext
from uniffy_proto.notes.v1.notes_pb import (
    GetBacklinksRequest,
    GetBacklinksResponse,
    GetNoteActivityRequest,
    GetNoteActivityResponse,
    GetNoteRequest,
    GetNoteResponse,
    ListNotesRequest,
    ListNotesResponse,
)

from uniffy.core.auth.permissions import resolve_effective_policy
from uniffy.core.auth.permissions.checker import PermissionChecker
from uniffy.core.auth.principal import current_user_id
from uniffy.core.converters import timestamp_to_datetime
from uniffy.core.types import ContentType, ParentSelection
from uniffy.domains.notes.browse.listing import NoteListQuery
from uniffy.domains.notes.converters import (
    node_type_from_proto,
    note_list_order_from_proto,
    note_section_from_proto,
    note_to_proto,
    note_to_reference,
)
from uniffy.domains.notes.reader import NoteReader
from uniffy.domains.notes.rpc.support import (
    map_domain_error,
    parse_uuid,
    resolve_note_policy,
    resolve_user_role,
)
from uniffy.domains.permissions.access import ResourceAccessResolver, ResourceKey
from uniffy.domains.tags.context import ContentTagReader
from uniffy.infrastructure.database import open_session


def _note_urn(note_id: UUID) -> str:
    return f"urn:uniffy:content:NOTE:{note_id}"


class NoteQueryHandlers:
    async def get_note(
        self,
        request: GetNoteRequest,
        ctx: RequestContext,
    ) -> GetNoteResponse:
        user_id = current_user_id()
        organization_id = parse_uuid(request.organization_id, "organization_id")
        note_id = parse_uuid(request.note_id, "note_id")
        try:
            async with open_session() as session:
                operations = NoteReader(session)
                note = await operations.get_by_id(user_id, organization_id, note_id)
                sharing = (await operations.get_notes_sharing_info([note], user_id)).get(note.id)
                tags_by_urn = await ContentTagReader(session).get_for_urns(
                    organization_id=organization_id,
                    content_urns=[_note_urn(note.id)],
                )
                user_role = await resolve_user_role(session, user_id, organization_id, note)
                effective_mode, effective_baseline = await resolve_note_policy(
                    session,
                    organization_id,
                    note,
                )
                ancestors = await operations.ancestors(user_id, organization_id, note)
                default_mode, default_baseline = await PermissionChecker(session).get_org_defaults(
                    organization_id,
                    ContentType.NOTE,
                )
                return GetNoteResponse(
                    note=note_to_proto(
                        note,
                        owner_info=sharing.owner_info if sharing else None,
                        shared_with=sharing.shared_with if sharing else None,
                        tags=tags_by_urn.get(_note_urn(note.id), []),
                        user_role=user_role,
                        effective_access_mode=effective_mode,
                        effective_baseline_role=effective_baseline,
                    ),
                    ancestors=[
                        note_to_reference(
                            ancestor,
                            *resolve_effective_policy(
                                ancestor.access_mode,
                                ancestor.baseline_role,
                                default_mode,
                                default_baseline,
                            ),
                        )
                        for ancestor in ancestors
                    ],
                )
        except ConnectError:
            raise
        except Exception as exc:
            raise map_domain_error("get_note", exc) from exc

    async def list_notes(
        self,
        request: ListNotesRequest,
        ctx: RequestContext,
    ) -> ListNotesResponse:
        user_id = current_user_id()
        organization_id = parse_uuid(request.organization_id, "organization_id")
        try:
            parent: UUID | ParentSelection | None = None
            if request.has_field("parent_id"):
                parent = (
                    ParentSelection.ROOT
                    if request.parent_id == ""
                    else parse_uuid(request.parent_id, "parent_id")
                )
            listing = NoteListQuery(
                section=note_section_from_proto(request.section),
                parent=parent,
                node_types=tuple(
                    dict.fromkeys(node_type_from_proto(value) for value in request.node_types)
                ),
                order=note_list_order_from_proto(request.order),
            )
            async with open_session() as session:
                operations = NoteReader(session)
                page = await operations.list_page(
                    user_id,
                    organization_id,
                    listing,
                    cursor=request.cursor if request.has_field("cursor") else None,
                    limit=request.limit,
                    include_counts=request.include_counts,
                    include_content=request.include_content,
                )
                notes = page.notes
                sharing = await operations.get_notes_sharing_info(notes, user_id)
                tags_by_urn = await ContentTagReader(session).get_for_urns(
                    organization_id=organization_id,
                    content_urns=[_note_urn(note.id) for note in notes],
                )
                default_mode, default_baseline = await PermissionChecker(session).get_org_defaults(
                    organization_id,
                    ContentType.NOTE,
                )
                decisions = await ResourceAccessResolver(session).resolve_page(
                    actor_id=user_id,
                    organization_id=organization_id,
                    keys=[ResourceKey(ContentType.NOTE, note.id) for note in notes],
                )
                proto_notes = []
                for note in notes:
                    info = sharing.get(note.id)
                    effective_mode, effective_baseline = resolve_effective_policy(
                        note.access_mode,
                        note.baseline_role,
                        default_mode,
                        default_baseline,
                    )
                    proto_notes.append(
                        note_to_proto(
                            note,
                            exclude_content=not request.include_content,
                            owner_info=info.owner_info if info else None,
                            shared_with=info.shared_with if info else None,
                            tags=tags_by_urn.get(_note_urn(note.id), []),
                            user_role=decisions[ResourceKey(ContentType.NOTE, note.id)].role,
                            effective_access_mode=effective_mode,
                            effective_baseline_role=effective_baseline,
                            has_children=page.has_children.get(note.id, False),
                        )
                    )

                response = ListNotesResponse(notes=proto_notes)
                if page.next_cursor is not None:
                    response.next_cursor = page.next_cursor
                if page.total_count is not None:
                    response.total_count = page.total_count
                    response.folder_count = page.folder_count or 0
                    response.counts_capped = page.counts_capped
                return response
        except ConnectError:
            raise
        except Exception as exc:
            raise map_domain_error("list_notes", exc) from exc

    async def get_backlinks(
        self,
        request: GetBacklinksRequest,
        ctx: RequestContext,
    ) -> GetBacklinksResponse:
        user_id = current_user_id()
        organization_id = parse_uuid(request.organization_id, "organization_id")
        note_id = parse_uuid(request.note_id, "note_id")
        try:
            async with open_session() as session:
                backlinks = await NoteReader(session).get_backlinks(
                    user_id,
                    organization_id,
                    note_id,
                )
                return GetBacklinksResponse(
                    backlinks=[note_to_reference(note) for note in backlinks],
                    total_count=len(backlinks),
                )
        except ConnectError:
            raise
        except Exception as exc:
            raise map_domain_error("get_backlinks", exc) from exc

    async def get_note_activity(
        self,
        request: GetNoteActivityRequest,
        ctx: RequestContext,
    ) -> GetNoteActivityResponse:
        user_id = current_user_id()
        organization_id = parse_uuid(request.organization_id, "organization_id")
        try:
            day_starts = [timestamp_to_datetime(start) for start in request.day_starts]
        except ValueError, OverflowError, OSError:
            raise ConnectError(Code.INVALID_ARGUMENT, "Invalid day_starts") from None
        try:
            async with open_session() as session:
                counts = await NoteReader(session).count_updates_by_day(
                    user_id, organization_id, day_starts
                )
                return GetNoteActivityResponse(counts=counts)
        except ConnectError:
            raise
        except Exception as exc:
            raise map_domain_error("get_note_activity", exc) from exc
