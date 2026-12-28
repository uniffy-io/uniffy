"""Channels, DMs, history, threads, reactions and read positions of the scale lab, in bulk.

Message ids are UUIDv7 stamped with the message time, so id order follows ``created_at`` the
way the unread and paging queries expect of real traffic.
"""

from uuid import UUID

from uniffy.scripts.org_scale.db import SeedConnection
from uniffy.scripts.org_scale.sizes import Scale
from uniffy.scripts.stress.chat_stress import CHAT_MESSAGES

REACTIONS = ["+1", "tada", "eyes", "heart", "rocket", "white_check_mark"]


async def seed_chat(
    conn: SeedConnection, *, organization_id: UUID, owner_id: UUID, scale: Scale
) -> None:
    await _channels(conn, organization_id, scale)
    await _members(conn, owner_id, scale)
    await _messages(conn)
    await _threads(conn)
    await _reactions(conn)
    await _read_cursors(conn)
    await _stats(conn)


async def _channels(conn: SeedConnection, organization_id: UUID, scale: Scale) -> None:
    await conn.execute(
        """
        CREATE TEMP TABLE scale_channels (
            channel_id uuid PRIMARY KEY, tier text NOT NULL, seq int NOT NULL,
            message_target int NOT NULL, owner_id uuid NOT NULL
        ) ON COMMIT DROP
        """
    )
    # The organization's default channels already exist; they become the all-hands rooms.
    await conn.execute(
        """
        INSERT INTO scale_channels
        SELECT id, 'general', row_number() OVER (ORDER BY created_at), 0, owner_id
        FROM chat_channels WHERE organization_id = $1::uuid AND is_default AND NOT is_deleted
        """,
        organization_id,
    )
    await conn.execute(
        """
        UPDATE scale_channels
        SET message_target = $1::int / (SELECT count(*) FROM scale_channels)
        """,
        scale.general_messages,
    )
    await conn.execute(
        """
        INSERT INTO chat_channels (id, organization_id, owner_id, name, slug, channel_type,
                                   created_at, updated_at, is_agent_dm)
        SELECT uuidv7(), $1::uuid,
               (SELECT user_id FROM scale_users WHERE n = 1 + (s.seq * 37) % $5::int),
               format('%s-%s', s.tier, s.seq), format('scale-%s-%s', s.tier, s.seq),
               CASE WHEN s.tier = 'big' OR s.seq % 10 < 7 THEN 'PUBLIC' ELSE 'PRIVATE' END
                   ::channeltype,
               now() - interval '200 days', now(), false
        FROM (
            SELECT 'big' AS tier, seq FROM generate_series(1, $2::int) AS seq
            UNION ALL SELECT 'dept', seq FROM generate_series(1, $3::int) AS seq
            UNION ALL SELECT 'small', seq FROM generate_series(1, $4::int) AS seq
        ) AS s
        """,
        organization_id,
        scale.big_channels,
        scale.dept_channels,
        scale.small_channels,
        scale.active,
    )
    await conn.execute(
        """
        CREATE TEMP TABLE scale_dm_pairs ON COMMIT DROP AS
        SELECT DISTINCT ON (least(a, b), greatest(a, b)) a, b
        FROM (
            SELECT 1 + (i - 1) % $1::int AS a,
                   CASE WHEN random() < 0.6 THEN 1 + floor(random() * $1::int)::int
                        ELSE 1 + floor(random() * $2::int)::int END AS b
            FROM generate_series(1, $3::int) AS i
        ) AS pairs
        WHERE a <> b
        """,
        scale.active,
        scale.members,
        scale.direct_channels,
    )
    await conn.execute(
        """
        INSERT INTO chat_channels (id, organization_id, owner_id, name, slug, channel_type,
                                   created_at, updated_at, is_agent_dm)
        SELECT uuidv7(), $1::uuid, ua.user_id, ua.full_name || ', ' || ub.full_name,
               format('scale-dm-%s-%s', p.a, p.b), 'DIRECT', now() - interval '200 days', now(),
               false
        FROM scale_dm_pairs p
        JOIN scale_users ua ON ua.n = p.a
        JOIN scale_users ub ON ub.n = p.b
        """,
        organization_id,
    )
    await conn.execute(
        """
        INSERT INTO scale_channels
        SELECT id, split_part(slug, '-', 2), split_part(slug, '-', 3)::int,
               CASE split_part(slug, '-', 2)
                   WHEN 'big' THEN $2::int WHEN 'dept' THEN $3::int
                   WHEN 'small' THEN $4::int ELSE $5::int END,
               owner_id
        FROM chat_channels WHERE organization_id = $1::uuid AND slug LIKE 'scale-%'
        """,
        organization_id,
        scale.big_messages,
        scale.dept_messages,
        scale.small_messages,
        scale.direct_messages,
    )
    await conn.execute("ANALYZE scale_channels")


async def _members(conn: SeedConnection, owner_id: UUID, scale: Scale) -> None:
    # Active members sit in five times as many department and small channels, so the people
    # the simulator signs in as carry a sidebar of about thirty channels.
    dept = 200 / scale.members
    small = 20 / scale.members
    await conn.execute(
        """
        CREATE TEMP TABLE scale_members ON COMMIT DROP AS
        SELECT c.channel_id, u.user_id
        FROM scale_channels c CROSS JOIN scale_users u
        WHERE c.tier = 'general'
           OR (c.tier = 'big' AND random() < 0.4)
           OR (c.tier = 'dept'
               AND random() < CASE WHEN u.n <= $1::int THEN $2::float8 * 5 ELSE $2::float8 END)
           OR (c.tier = 'small'
               AND random() < CASE WHEN u.n <= $1::int THEN $3::float8 * 5 ELSE $3::float8 END)
        UNION
        SELECT c.channel_id, c.owner_id FROM scale_channels c WHERE c.tier <> 'general'
        UNION
        SELECT c.channel_id, u.user_id
        FROM scale_channels c JOIN scale_users u ON u.n = split_part(
            (SELECT slug FROM chat_channels WHERE id = c.channel_id), '-', 4)::int
        WHERE c.tier = 'dm'
        UNION
        -- The lab owner browses as a member of the bigger rooms.
        SELECT c.channel_id, $4::uuid FROM scale_channels c
        WHERE c.tier IN ('big', 'general') OR (c.tier = 'dept' AND c.seq <= 10)
           OR (c.tier = 'small' AND c.seq <= 20)
        """,
        scale.active,
        dept,
        small,
        owner_id,
    )
    await conn.execute("ALTER TABLE scale_members ADD PRIMARY KEY (channel_id, user_id)")
    await conn.execute(
        """
        INSERT INTO chat_channel_members (channel_id, subject_type, subject_id, user_id, role,
                                          joined_at)
        SELECT m.channel_id, 'USER', m.user_id, m.user_id,
               CASE WHEN m.user_id = c.owner_id THEN 'OWNER' ELSE 'MEMBER' END::channelrole,
               now() - interval '200 days'
        FROM scale_members m JOIN scale_channels c USING (channel_id)
        ON CONFLICT DO NOTHING
        """
    )
    await conn.execute(
        """
        CREATE TEMP TABLE scale_rosters ON COMMIT DROP AS
        SELECT channel_id, array_agg(user_id) AS members FROM scale_members GROUP BY channel_id;
        ALTER TABLE scale_rosters ADD PRIMARY KEY (channel_id);
        ANALYZE scale_members, scale_rosters
        """
    )


async def _messages(conn: SeedConnection) -> None:
    # Each channel's history spreads evenly over 180 days; 2% of messages mention a member.
    await conn.execute(
        """
        INSERT INTO chat_messages (id, channel_id, sender_id, sender_type, content,
                                   mentioned_urns, created_at, updated_at)
        SELECT uuidv7(t.at - clock_timestamp()), c.channel_id,
               r.members[1 + floor(random() * cardinality(r.members))::int], 'USER',
               CASE WHEN t.mentioned IS NULL THEN t.phrase
                    ELSE t.phrase || ' [[[Member|urn:uniffy:content:USER:' || t.mentioned || ']]]'
               END,
               CASE WHEN t.mentioned IS NOT NULL
                    THEN ARRAY['urn:uniffy:content:USER:' || t.mentioned] END,
               t.at, t.at
        FROM scale_channels c
        JOIN scale_rosters r USING (channel_id)
        CROSS JOIN LATERAL generate_series(1, c.message_target) AS i
        CROSS JOIN LATERAL (
            SELECT now() - interval '180 days' * (1 - i::float8 / c.message_target)
                       - random() * interval '20 seconds' AS at,
                   ($1::text[])[1 + floor(random() * cardinality($1::text[]))::int] AS phrase,
                   CASE WHEN random() < 0.02 AND i > 0
                        THEN r.members[1 + floor(random() * cardinality(r.members))::int]
                   END AS mentioned
        ) AS t
        """,
        CHAT_MESSAGES,
    )


async def _threads(conn: SeedConnection) -> None:
    await conn.execute(
        """
        CREATE TEMP TABLE scale_roots ON COMMIT DROP AS
        SELECT m.id AS root_id, m.channel_id, m.sender_id, m.created_at,
               1 + floor(random() * 9)::int AS replies
        FROM chat_messages m JOIN scale_channels c USING (channel_id)
        WHERE c.tier <> 'dm' AND m.root_id IS NULL AND random() < 0.02
        """
    )
    await conn.execute(
        """
        INSERT INTO chat_messages (id, channel_id, sender_id, sender_type, content, root_id,
                                   created_at, updated_at)
        SELECT uuidv7(t.at - clock_timestamp()), s.channel_id,
               r.members[1 + floor(random() * cardinality(r.members))::int], 'USER', t.phrase,
               s.root_id, t.at, t.at
        FROM scale_roots s
        JOIN scale_rosters r USING (channel_id)
        CROSS JOIN LATERAL generate_series(1, s.replies) AS i
        CROSS JOIN LATERAL (
            SELECT least(now(), s.created_at + i * interval '6 minutes') AS at,
                   ($1::text[])[1 + floor(random() * cardinality($1::text[]))::int] AS phrase
        ) AS t
        """,
        CHAT_MESSAGES,
    )
    await conn.execute(
        """
        INSERT INTO chat_threads (root_message_id, channel_id, root_sender_id, created_at)
        SELECT root_id, channel_id, sender_id, created_at FROM scale_roots;
        INSERT INTO chat_thread_stats (root_message_id, reply_count, last_reply_at)
        SELECT m.root_id, count(*), max(m.created_at)
        FROM chat_messages m JOIN scale_roots s ON s.root_id = m.root_id
        GROUP BY m.root_id;
        INSERT INTO chat_thread_participants (root_message_id, subject_type, subject_id, user_id)
        SELECT DISTINCT p.root_id, 'USER'::subjecttype, p.sender_id, p.sender_id
        FROM (
            SELECT root_id, sender_id FROM scale_roots
            UNION SELECT m.root_id, m.sender_id
            FROM chat_messages m JOIN scale_roots s ON s.root_id = m.root_id
        ) AS p
        """
    )


async def _reactions(conn: SeedConnection) -> None:
    await conn.execute(
        """
        INSERT INTO chat_reactions (message_id, user_id, emoji, created_at)
        SELECT m.id, r.members[1 + floor(random() * cardinality(r.members))::int],
               ($1::text[])[1 + floor(random() * cardinality($1::text[]))::int], m.created_at
        FROM chat_messages m
        JOIN scale_rosters r USING (channel_id)
        CROSS JOIN LATERAL generate_series(
            1, 1 + floor(random() * 3)::int + 0 * length(m.content)
        ) AS k
        WHERE random() < 0.03
        ON CONFLICT DO NOTHING
        """,
        REACTIONS,
    )


async def _read_cursors(conn: SeedConnection) -> None:
    # 15% never opened the channel, 64% read to the end, the rest stopped up to 60 roots back.
    # The lateral reads a column of the outer row so random() runs once per membership.
    # 15% never opened the channel, 60% read to the end, the rest stopped up to 60 roots back.
    await conn.execute(
        """
        INSERT INTO chat_read_cursors (channel_id, user_id, last_read_message_id, last_read_at,
                                       revision)
        SELECT m.channel_id, m.user_id, last.id, last.created_at, uuidv7()
        FROM scale_members m
        CROSS JOIN LATERAL (SELECT random() AS r, m.user_id IS NOT NULL AS keep) AS x
        CROSS JOIN LATERAL (
            SELECT cm.id, cm.created_at FROM chat_messages cm
            WHERE cm.channel_id = m.channel_id AND cm.root_id IS NULL AND cm.is_deleted = false
            ORDER BY cm.created_at DESC, cm.id DESC
            OFFSET CASE WHEN x.r < 0.75 THEN 0 ELSE floor(random() * 60)::int END
            LIMIT 1
        ) AS last
        WHERE x.keep AND x.r >= 0.15
        ON CONFLICT (channel_id, user_id) DO NOTHING
        """
    )


async def _stats(conn: SeedConnection) -> None:
    await conn.execute(
        """
        INSERT INTO chat_channel_stats (channel_id, message_count, root_message_count,
                                        last_message_at, last_root_message_at, member_count)
        SELECT c.channel_id, count(m.id), count(m.id) FILTER (WHERE m.root_id IS NULL),
               max(m.created_at), max(m.created_at) FILTER (WHERE m.root_id IS NULL),
               (SELECT count(*) FROM chat_channel_members cm WHERE cm.channel_id = c.channel_id)
        FROM scale_channels c LEFT JOIN chat_messages m USING (channel_id)
        GROUP BY c.channel_id
        ON CONFLICT (channel_id) DO UPDATE SET
            message_count = excluded.message_count,
            root_message_count = excluded.root_message_count,
            last_message_at = excluded.last_message_at,
            last_root_message_at = excluded.last_root_message_at,
            member_count = excluded.member_count
        """
    )
