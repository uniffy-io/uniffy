"""Who gets which message when many streams share one connection."""

import asyncio
import random

from uniffy.infrastructure.valkey import subscription
from uniffy.tests.integration.internal.valkey.conftest import (
    READY,
    Lab,
    becomes,
    client_ids,
    next_event,
)


async def test_streams_share_a_connection_and_each_gets_only_its_own_channel(lab: Lab) -> None:
    pool = lab.pool()
    # Names that contain, extend or would glob match one another.
    names = ["user:1", "user:10", "user:1:x", "user:", "user:*", "user:?", "user:[1]", "USER:1"]
    with lab.joined(pool, {name: (name,) for name in names}) as streams:
        for stream in streams.values():
            assert await next_event(stream) is READY
        assert len(client_ids(pool)) == 1

        for name in ["user:2", *names]:
            await lab.publish(name, sent_to=name)
        for name in names:
            await lab.publish(name, last=True)

        for name, stream in streams.items():
            assert [await next_event(stream) for _ in range(2)] == [
                {"sent_to": name},
                {"last": True},
            ]


async def test_events_of_many_users_and_organizations_never_cross(lab: Lab) -> None:
    pool = lab.pool(limit=3)
    chosen = random.Random(7)
    home = {f"u{number}": f"org{number % 4}" for number in range(24)}
    channels = {user: (f"notifications:{user}", f"content:{org}") for user, org in home.items()}
    with lab.joined(pool, channels) as streams:
        for stream in streams.values():
            assert await next_event(stream) is READY
        assert len(client_ids(pool)) == 3

        expected: dict[str, list[dict]] = {user: [] for user in home}
        for number in range(400):
            name = chosen.choice([name for names in channels.values() for name in names])
            await lab.publish(name, to=name, number=number)
            for user, names in channels.items():
                if name in names:
                    expected[user].append({"to": name, "number": number})
        for user in home:
            await lab.publish(f"notifications:{user}", last=user)
            expected[user].append({"last": user})

        for user, stream in streams.items():
            assert [await next_event(stream) for _ in expected[user]] == expected[user]


async def test_the_last_stream_to_leave_a_channel_unsubscribes_it(lab: Lab) -> None:
    pool = lab.pool()
    with lab.join(pool, "held") as holder:
        assert await next_event(holder) is READY
        with lab.join(pool, "shared") as first:
            with lab.join(pool, "shared", "own") as second:
                assert await next_event(first) is READY
                assert await next_event(second) is READY
                assert await lab.channels() == {"held", "shared", "own"}
            await becomes({"held", "shared"}, lab.channels)
            await lab.publish("shared", still="here")
            assert await next_event(first) == {"still": "here"}
        await becomes({"held"}, lab.channels)


async def test_two_streams_of_one_user_on_one_connection_both_get_every_event(lab: Lab) -> None:
    pool = lab.pool()
    with lab.join(pool, "chat:user:1") as laptop, lab.join(pool, "chat:user:1") as phone:
        assert len(pool._connections) == 1
        for stream in (laptop, phone):
            assert await next_event(stream) is READY
        await lab.publish("chat:user:1", number=1)
        for stream in (laptop, phone):
            assert await next_event(stream) == {"number": 1}


async def test_a_channel_left_and_joined_in_the_same_breath_stays_subscribed(lab: Lab) -> None:
    pool = lab.pool()
    chosen = random.Random(11)
    with lab.join(pool, "held") as holder:
        assert await next_event(holder) is READY
        for number in range(300):
            with lab.join(pool, "contested") as leaving:
                if chosen.random() < 0.5:
                    assert await next_event(leaving) is READY
            for _ in range(chosen.randrange(4)):
                await asyncio.sleep(0)
            with lab.join(pool, "contested") as joining:
                assert await next_event(joining) is READY
                await lab.publish("contested", number=number)
                assert await next_event(joining) == {"number": number}


async def test_a_burst_larger_than_the_queue_reaches_a_consumer_that_keeps_up(lab: Lab) -> None:
    pool = lab.pool()
    total = subscription.QUEUE_LIMIT * 3
    with lab.join(pool, "burst") as stream:
        assert await next_event(stream) is READY

        async def consume() -> list[object]:
            return [await next_event(stream) for _ in range(total)]

        consuming = asyncio.create_task(consume())
        async with lab.observer.pipeline(transaction=False) as pipe:
            for number in range(total):
                pipe.publish(lab.name("burst"), b'{"number":%d}' % number)
            await pipe.execute()
        assert await consuming == [{"number": number} for number in range(total)]
