"""Tests for the tag visibility trim over loaded rows."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock, patch

from uniffy.core.models.tags.tag import Tag
from uniffy.core.types import generate_id
from uniffy.domains.tags.visibility import TagVisibilityFilter


def _make_tag(*, organization_id=None, created_by=None, name="docs") -> Tag:
    return Tag(
        id=generate_id(),
        organization_id=organization_id or generate_id(),
        name=name,
        slug=name.lower(),
        created_by=created_by,
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
    )


class TestVisibilityFilter:
    async def test_filter_returns_all_visible_tags(self) -> None:
        org_id = generate_id()
        user_id = generate_id()
        session = MagicMock()
        visibility = TagVisibilityFilter(session, user_id, org_id)
        tags = [_make_tag(organization_id=org_id) for _ in range(3)]

        with patch(
            "uniffy.domains.tags.visibility.filter.compute_visible_tag_ids",
            new=AsyncMock(return_value={tag.id for tag in tags}),
        ):
            result = await visibility.filter_visible(tags)

        assert result == tags

    async def test_intersects_against_live_visible_set(self) -> None:
        org_id = generate_id()
        user_id = generate_id()
        session = MagicMock()
        visibility = TagVisibilityFilter(session, user_id, org_id)

        visible_tag = _make_tag(organization_id=org_id)
        invisible_tag = _make_tag(organization_id=org_id)

        with patch(
            "uniffy.domains.tags.visibility.filter.compute_visible_tag_ids",
            new=AsyncMock(return_value={visible_tag.id}),
        ):
            result = await visibility.filter_visible([visible_tag, invisible_tag])

        assert result == [visible_tag]

    async def test_empty_visible_set_drops_everything(self) -> None:
        org_id = generate_id()
        user_id = generate_id()
        session = MagicMock()
        visibility = TagVisibilityFilter(session, user_id, org_id)
        tags = [_make_tag(organization_id=org_id) for _ in range(2)]

        with patch(
            "uniffy.domains.tags.visibility.filter.compute_visible_tag_ids",
            new=AsyncMock(return_value=set()),
        ):
            result = await visibility.filter_visible(tags)

        assert result == []

    async def test_visible_id_set_returns_every_visible_input(self) -> None:
        org_id = generate_id()
        user_id = generate_id()
        session = MagicMock()
        visibility = TagVisibilityFilter(session, user_id, org_id)
        tags = [_make_tag(organization_id=org_id) for _ in range(2)]

        with patch(
            "uniffy.domains.tags.visibility.filter.compute_visible_tag_ids",
            new=AsyncMock(return_value={tag.id for tag in tags}),
        ):
            ids = await visibility.visible_id_set(tags)

        assert ids == {t.id for t in tags}

    async def test_is_visible_true(self) -> None:
        org_id = generate_id()
        user_id = generate_id()
        session = MagicMock()
        visibility = TagVisibilityFilter(session, user_id, org_id)
        tag = _make_tag(organization_id=org_id, created_by=generate_id())

        with patch(
            "uniffy.domains.tags.visibility.filter.compute_visible_tag_ids",
            new=AsyncMock(return_value={tag.id}),
        ):
            assert await visibility.is_visible(tag)

    async def test_is_visible_membership(self) -> None:
        org_id = generate_id()
        user_id = generate_id()
        session = MagicMock()
        visibility = TagVisibilityFilter(session, user_id, org_id)
        visible_tag = _make_tag(organization_id=org_id)
        invisible_tag = _make_tag(organization_id=org_id)

        with patch(
            "uniffy.domains.tags.visibility.filter.compute_visible_tag_ids",
            new=AsyncMock(return_value={visible_tag.id}),
        ):
            assert await visibility.is_visible(visible_tag) is True
            assert await visibility.is_visible(invisible_tag) is False
