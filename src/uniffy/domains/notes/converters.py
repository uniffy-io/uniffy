"""Proto <-> domain converters for the notes domain."""

from uniffy_proto.notes.v1.notes_pb import (
    NodeType as ProtoNodeType,
)
from uniffy_proto.notes.v1.notes_pb import (
    Note as ProtoNote,
)
from uniffy_proto.notes.v1.notes_pb import (
    NoteIcon as ProtoNoteIcon,
)
from uniffy_proto.notes.v1.notes_pb import (
    NoteListOrder as ProtoNoteListOrder,
)
from uniffy_proto.notes.v1.notes_pb import (
    NoteOwner as ProtoNoteOwner,
)
from uniffy_proto.notes.v1.notes_pb import (
    NoteReference,
)
from uniffy_proto.notes.v1.notes_pb import (
    NoteSection as ProtoNoteSection,
)
from uniffy_proto.notes.v1.notes_pb import (
    NoteShareTarget as ProtoNoteShareTarget,
)

from uniffy.core.converters import datetime_to_timestamp
from uniffy.core.converters.common_proto import (
    access_mode_to_proto,
    content_role_to_proto,
)
from uniffy.core.errors import ValidationError
from uniffy.core.json_codec import dumps_str
from uniffy.core.models.notes.note import Note
from uniffy.core.models.tags.tag import Tag
from uniffy.core.types import AccessMode, ContentRole, NodeType
from uniffy.domains.notes.browse.listing import NoteListOrder, NoteSection
from uniffy.domains.tags.converters import tag_to_proto

NODE_TYPE_TO_PROTO: dict[NodeType, ProtoNodeType] = {
    NodeType.NOTE: ProtoNodeType.NOTE,
    NodeType.FOLDER: ProtoNodeType.FOLDER,
    NodeType.TEMPLATE: ProtoNodeType.TEMPLATE,
    NodeType.CANVAS: ProtoNodeType.CANVAS,
}

NODE_TYPE_FROM_PROTO: dict[ProtoNodeType, NodeType] = {
    ProtoNodeType.UNSPECIFIED: NodeType.NOTE,
    ProtoNodeType.NOTE: NodeType.NOTE,
    ProtoNodeType.FOLDER: NodeType.FOLDER,
    ProtoNodeType.TEMPLATE: NodeType.TEMPLATE,
    ProtoNodeType.CANVAS: NodeType.CANVAS,
}


def node_type_from_proto(value: ProtoNodeType) -> NodeType:
    return NODE_TYPE_FROM_PROTO.get(value, NodeType.NOTE)


_SECTION_FROM_PROTO: dict[ProtoNoteSection, NoteSection | None] = {
    ProtoNoteSection.UNSPECIFIED: None,
    ProtoNoteSection.PERSONAL: NoteSection.PERSONAL,
    ProtoNoteSection.SHARED: NoteSection.SHARED,
    ProtoNoteSection.ORGANIZATION: NoteSection.ORGANIZATION,
    ProtoNoteSection.TRASH: NoteSection.TRASH,
}


_ORDER_FROM_PROTO: dict[ProtoNoteListOrder, NoteListOrder] = {
    ProtoNoteListOrder.UNSPECIFIED: NoteListOrder.TREE,
    ProtoNoteListOrder.TREE: NoteListOrder.TREE,
    ProtoNoteListOrder.RECENT: NoteListOrder.RECENT,
}


def note_section_from_proto(value: ProtoNoteSection) -> NoteSection | None:
    if value not in _SECTION_FROM_PROTO:
        raise ValidationError("section", "Unknown section")
    return _SECTION_FROM_PROTO[value]


def note_list_order_from_proto(value: ProtoNoteListOrder) -> NoteListOrder:
    order = _ORDER_FROM_PROTO.get(value)
    if order is None:
        raise ValidationError("order", "Unknown order")
    return order


def note_to_proto(
    note: Note,
    user_role: ContentRole | None = None,
    exclude_content: bool = False,
    owner_info: dict | None = None,
    shared_with: list[dict] | None = None,
    tags: list[Tag] | None = None,
    effective_access_mode: AccessMode | None = None,
    effective_baseline_role: ContentRole | None = None,
    has_children: bool = False,
) -> ProtoNote:
    resolved_mode = effective_access_mode if effective_access_mode is not None else note.access_mode
    resolved_baseline = (
        effective_baseline_role if effective_baseline_role is not None else note.baseline_role
    )
    proto_note = ProtoNote(
        id=str(note.id),
        organization_id=str(note.organization_id),
        owner_id=str(note.owner_id),
        access_mode=access_mode_to_proto(resolved_mode) if resolved_mode is not None else 0,
        node_type=NODE_TYPE_TO_PROTO.get(note.node_type, ProtoNodeType.NOTE),
        title=note.title,
        content="" if exclude_content else _serialize_body(note),
        slug=note.slug,
        is_deleted=note.is_deleted,
        version=note.version,
        metadata=_build_metadata_dict(note),
        created_at=datetime_to_timestamp(note.created_at),
        updated_at=datetime_to_timestamp(note.updated_at),
        outgoing_references=note.outgoing_references or [],
        tags=[tag_to_proto(t) for t in tags] if tags else [],
        has_children=has_children,
    )

    if resolved_baseline is not None:
        proto_note.baseline_role = content_role_to_proto(resolved_baseline)
    if user_role is not None:
        proto_note.user_role = content_role_to_proto(user_role)
    if note.parent_id:
        proto_note.parent_id = str(note.parent_id)
    if note.deleted_at:
        proto_note.deleted_at = datetime_to_timestamp(note.deleted_at)

    icon = _build_icon_proto(note)
    if icon is not None:
        proto_note.icon = icon

    if owner_info:
        proto_note.owner_info = ProtoNoteOwner(
            id=str(owner_info.get("id", "")),
            name=owner_info.get("name", ""),
            email=owner_info.get("email", ""),
        )

    if shared_with:
        for target in shared_with:
            proto_note.shared_with.append(_share_target_to_proto(target))

    return proto_note


def note_to_reference(
    note: Note,
    effective_access_mode: AccessMode | None = None,
    effective_baseline_role: ContentRole | None = None,
) -> NoteReference:
    """Convert a :class:`Note` to a lightweight backlink reference."""
    resolved_mode = effective_access_mode if effective_access_mode is not None else note.access_mode
    resolved_baseline = (
        effective_baseline_role if effective_baseline_role is not None else note.baseline_role
    )
    ref = NoteReference(
        id=str(note.id),
        title=note.title,
        slug=note.slug,
        owner_id=str(note.owner_id),
        updated_at=datetime_to_timestamp(note.updated_at),
        access_mode=access_mode_to_proto(resolved_mode) if resolved_mode is not None else 0,
        node_type=NODE_TYPE_TO_PROTO.get(note.node_type, ProtoNodeType.NOTE),
    )
    if resolved_baseline is not None:
        ref.baseline_role = content_role_to_proto(resolved_baseline)
    icon = _build_icon_proto(note)
    if icon is not None:
        ref.icon = icon
    return ref


def _serialize_body(note: Note) -> str:
    # Canvas notes serialize ``canvas_content`` as JSON; rest use ``content``.
    if note.node_type == NodeType.CANVAS and note.canvas_content:
        return dumps_str(note.canvas_content)
    return note.content


def _build_metadata_dict(note: Note) -> dict[str, str]:
    # Skips ``icon`` (handled separately) and JSON-encodes non-string values.
    if not note.note_metadata:
        return {}

    out: dict[str, str] = {}
    for key, val in note.note_metadata.items():
        if key == "icon":  # noqa: PLR2004
            continue
        out[key] = val if isinstance(val, str) else dumps_str(val)
    return out


def _build_icon_proto(note: Note) -> ProtoNoteIcon | None:
    if not note.note_metadata:
        return None
    icon_data = note.note_metadata.get("icon")
    if not isinstance(icon_data, dict):
        return None
    return ProtoNoteIcon(
        icon_type=icon_data.get("type", ""),
        value=icon_data.get("value", ""),
    )


def _share_target_to_proto(target: dict) -> ProtoNoteShareTarget:
    return ProtoNoteShareTarget(
        id=str(target.get("id", "")),
        type=target.get("type", ""),
        name=target.get("name", ""),
        email=target.get("email", ""),
        member_count=target.get("member_count", 0),
        role=_role_value_to_proto(target.get("role")),
    )


def _role_value_to_proto(role_value: str | None) -> ContentRole.value:
    if role_value is None:
        return content_role_to_proto(ContentRole.VIEWER)
    try:
        return content_role_to_proto(ContentRole(role_value))
    except ValueError:
        return content_role_to_proto(ContentRole.VIEWER)
