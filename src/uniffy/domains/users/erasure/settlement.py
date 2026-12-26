"""Settle what an erased person leaves in each organization, one recorded step at a time."""

from functools import partial
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search import SearchIndexer
from uniffy.core.storage import ObjectStorage
from uniffy.core.users.erasure import (
    ErasureScope,
    ErasureServices,
    OrganizationEraser,
    organization_erasers,
)
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle
from uniffy.domains.organizations.security import SecurityOperations
from uniffy.domains.users.erasure.labels import scrub_mention_labels
from uniffy.domains.users.erasure.organizations import ErasedMembership, OrganizationDeparture
from uniffy.domains.users.erasure.steps import (
    ORGANIZATION_KEY_PREFIX,
    RecordedSteps,
    organization_key,
)

_LISTING = "organizations"
_DELETION = ":delete"
_MEMBERSHIP = ":membership"
_PURGE_PLANNED = ":purge_planned"
_PURGE_DONE = ":purge"


async def _nothing() -> None:
    return None


class OrganizationSettlement:
    def __init__(
        self,
        session: AsyncSession,
        steps: RecordedSteps,
        *,
        storage: ObjectStorage,
        search_indexer: SearchIndexer,
        call_lifecycle: CallRevocationLifecycle,
        buffer: UpdateBuffer,
    ) -> None:
        self._session = session
        self._steps = steps
        self._buffer = buffer
        self._user_id = steps.run.user_id
        self._services = ErasureServices(search_indexer=search_indexer, storage=storage)
        self._departure = OrganizationDeparture(
            session, storage=storage, search_indexer=search_indexer, call_lifecycle=call_lifecycle
        )

    async def settle_all(self, *, last: UUID | None) -> bool:
        """True once every eraser is done in every organization, so nothing there still needs the
        person's name or adds a row about them. Leaving, relabelling and purging may be open.
        """
        self._steps.enter(_LISTING)
        memberships = await self._departure.memberships(self._user_id)
        settled = True
        for listed in sorted(memberships, key=lambda item: item.organization_id == last):
            # Settling the ones before can take minutes, in which people join and leave.
            self._steps.enter(_LISTING)
            for membership in await self._current(listed.organization_id):
                settled = await self._settle(membership) and settled
        await self._resume_purges()
        return settled

    async def _settle(self, membership: ErasedMembership) -> bool:
        key = organization_key(membership.organization_id)
        await self._delete_if_abandoned(key, membership)
        membership = next(iter(await self._current(membership.organization_id)), membership)
        settled = await self._run_erasers(key, membership)
        left = settled and await self._leave(key, membership)
        # Whoever deleted it, an organization whose only person is erased has nobody to wait for.
        if membership.owned_alone and membership.organization_deleted:
            if left:
                await self._purge(key, membership.organization_id)
        else:
            await self._steps.perform(
                f"{key}:mention_labels",
                partial(
                    scrub_mention_labels,
                    self._session,
                    membership.organization_id,
                    self._user_id,
                    buffer=self._buffer,
                    search_indexer=self._services.search_indexer,
                ),
                record=settled,
            )
        return settled

    async def _current(self, organization_id: UUID) -> list[ErasedMembership]:
        return await self._departure.memberships(self._user_id, organization_id)

    async def _delete_if_abandoned(self, key: str, membership: ErasedMembership) -> None:
        """Everyone else left for good during the grace period; nobody remains to own it."""
        deletion_key = f"{key}{_DELETION}"
        abandoned = (
            membership.is_active and membership.owned_alone and not membership.organization_deleted
        )
        if not abandoned and not self._steps.is_done(deletion_key):
            return
        organization_id = membership.organization_id
        if not await self._steps.perform(
            deletion_key,
            partial(self._departure.stage_abandoned_deletion, self._user_id, organization_id),
        ):
            return
        await self._steps.perform(
            f"{deletion_key}_effects",
            partial(
                self._departure.finish_abandoned_deletion,
                organization_id,
                self._steps.facts(deletion_key),
            ),
        )

    async def _run_erasers(self, key: str, membership: ErasedMembership) -> bool:
        """They run in order and some build on the ones before, so after a failure the rest do
        what they can now and count as done only in a run where nothing before them is open.
        """
        settled = True
        for name, eraser in organization_erasers().items():
            settled = (
                await self._steps.perform(
                    f"{key}:{name}",
                    partial(self._run_eraser, key, membership, eraser),
                    record=settled,
                )
                and settled
            )
        return settled

    async def _run_eraser(
        self, key: str, membership: ErasedMembership, eraser: OrganizationEraser
    ) -> None:
        # The erasure ends the membership itself, so an inactive row alone does not say that the
        # person had left before: only the recorded step tells the two apart.
        ended = not membership.is_active and not self._steps.is_done(f"{key}{_MEMBERSHIP}")
        scope = ErasureScope(
            user_id=self._user_id,
            organization_id=membership.organization_id,
            # The work of someone who had left is the organization's, whoever is still in it.
            organization_continues=ended or membership.other_people > 0,
            delete_authored_content=not ended
            and self._steps.run.delete_authored_content
            and await self._authored_content_may_go(membership.organization_id),
            membership_ended=ended,
        )
        await eraser(self._session, scope, self._services)

    async def _authored_content_may_go(self, organization_id: UUID) -> bool:
        settings = await SecurityOperations(self._session).get(organization_id)
        return settings.authored_content_erasure_allowed

    async def _leave(self, key: str, membership: ErasedMembership) -> bool:
        """The membership ends in one commit with the facts its effects need, so a run stopped in
        between still signs the person out, tells the new owner and moves the receipts.
        """
        membership_key = f"{key}{_MEMBERSHIP}"
        if not membership.is_active and not self._steps.is_done(membership_key):
            return True
        organization_id = membership.organization_id
        if not await self._steps.perform(
            membership_key,
            partial(self._departure.stage_leaving, self._user_id, organization_id),
        ):
            return False
        facts = self._steps.facts(membership_key)
        finished = await self._steps.perform(
            f"{membership_key}_effects",
            partial(self._departure.finish_leaving, self._user_id, organization_id, facts),
        )
        welcomed = await self._steps.perform(
            f"{key}:new_owner", partial(self._departure.welcome_owner, organization_id, facts)
        )
        return finished and welcomed

    async def _purge(self, key: str, organization_id: UUID) -> None:
        """The purge removes the membership rows this run found the organization through, so the
        intent is recorded first and an interrupted purge is picked up from it.
        """
        if await self._steps.perform(f"{key}{_PURGE_PLANNED}", _nothing):
            await self._finish_purge(key, organization_id)

    async def _finish_purge(self, key: str, organization_id: UUID) -> None:
        await self._steps.perform(
            f"{key}{_PURGE_DONE}",
            partial(self._departure.purge_if_still_alone, self._user_id, organization_id),
        )

    async def _resume_purges(self) -> None:
        for step in list(self._steps.run.progress):
            key = step.removesuffix(_PURGE_PLANNED)
            if key == step or self._steps.has_failed(f"{key}{_PURGE_DONE}"):
                continue
            await self._finish_purge(key, UUID(key.removeprefix(ORGANIZATION_KEY_PREFIX)))
