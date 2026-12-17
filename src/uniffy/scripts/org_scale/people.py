"""Members, teams and simulator sessions of the scale lab, written in bulk.

Every statement runs on the seed transaction's connection and leaves ``scale_users`` (n,
user_id, full_name) and ``scale_teams`` (t, group_id) behind for the later steps.
"""

from uuid import UUID

from uniffy.scripts.org_scale.db import SeedConnection

USER_PREFIX = "org-scale"
SIMULATOR_AGENT = "org-scale-simulator"

FIRST_NAMES = [
    "Ada", "Ben", "Cleo", "Dev", "Ema", "Finn", "Gia", "Hugo", "Ines", "Jon", "Kai", "Lena",
    "Milo", "Nia", "Omar", "Pia", "Quin", "Rosa", "Sam", "Tara", "Uri", "Vera", "Wes", "Yara",
]  # fmt: skip
LAST_NAMES = [
    "Abbott", "Berg", "Costa", "Diaz", "Eklund", "Fischer", "Grant", "Haas", "Ito", "Jensen",
    "Kovac", "Lund", "Mori", "Novak", "Ortiz", "Petrov", "Quist", "Rossi", "Sato", "Tan",
]  # fmt: skip


def user_email(n: int) -> str:
    return f"{USER_PREFIX}-{n}@uniffy.local"


async def seed_people(
    conn: SeedConnection,
    *,
    organization_id: UUID,
    owner_id: UUID,
    members: int,
    active: int,
    teams: int,
) -> None:
    # No password: the simulator signs in with minted tokens, nobody types one.
    await conn.execute(
        """
        INSERT INTO login_users (id, email, username, full_name, is_active, email_verified,
                                 token_version, cache_key_seed, created_at)
        SELECT uuidv7(), format('%s-%s@uniffy.local', $1::text, n), format('%s-%s', $1::text, n),
               format('%s %s', ($2::text[])[1 + n % cardinality($2::text[])],
                      ($3::text[])[1 + (n / cardinality($2::text[])) % cardinality($3::text[])]),
               true, true, 1, decode(md5(random()::text) || md5(random()::text), 'hex'), now()
        FROM generate_series(1, $4::int) AS n
        ON CONFLICT DO NOTHING
        """,
        USER_PREFIX,
        FIRST_NAMES,
        LAST_NAMES,
        members,
    )
    await conn.execute(
        """
        CREATE TEMP TABLE scale_users ON COMMIT DROP AS
        SELECT substring(username FROM '([0-9]+)$')::int AS n, id AS user_id, full_name
        FROM login_users
        WHERE username ~ ('^' || $1::text || '-[0-9]+$')
          AND substring(username FROM '([0-9]+)$')::int <= $2::int
        """,
        USER_PREFIX,
        members,
    )
    await conn.execute("CREATE UNIQUE INDEX ON scale_users (n); ANALYZE scale_users")
    await conn.execute(
        """
        INSERT INTO login_organization_members (id, user_id, organization_id, role, is_active,
                                                joined_at, source)
        SELECT uuidv7(), u.user_id, $1::uuid,
               CASE WHEN u.n <= 20 THEN 'ADMIN' ELSE 'MEMBER' END::organizationrole, true,
               now() - random() * interval '700 days', 'ADDED'
        FROM scale_users u
        WHERE NOT EXISTS (
            SELECT 1 FROM login_organization_members m
            WHERE m.user_id = u.user_id AND m.organization_id = $1::uuid
        )
        """,
        organization_id,
    )
    await _seed_teams(conn, organization_id=organization_id, owner_id=owner_id, teams=teams)
    await conn.execute(
        """
        INSERT INTO login_user_sessions (id, user_id, ip_address, user_agent, device_label,
                                         created_at, last_activity, organization_id)
        SELECT uuidv7(), u.user_id, '127.0.0.1', $2::text, $2::text, now(), now(), $1::uuid
        FROM scale_users u
        WHERE u.n <= $3::int
        """,
        organization_id,
        SIMULATOR_AGENT,
        active,
    )


async def _seed_teams(
    conn: SeedConnection, *, organization_id: UUID, owner_id: UUID, teams: int
) -> None:
    await conn.execute(
        """
        INSERT INTO login_groups (id, organization_id, name, slug, is_private,
                                  created_by_user_id, created_at, updated_at, kind, lead_user_id)
        SELECT uuidv7(), $1::uuid, format('Team %s', t), format('scale-team-%s', t), false,
               $2::uuid, now(), now(), 'TEAM', (SELECT user_id FROM scale_users WHERE n = t)
        FROM generate_series(1, $3::int) AS t
        """,
        organization_id,
        owner_id,
        teams,
    )
    await conn.execute(
        """
        CREATE TEMP TABLE scale_teams ON COMMIT DROP AS
        SELECT substring(slug FROM '([0-9]+)$')::int AS t, id AS group_id
        FROM login_groups
        WHERE organization_id = $1::uuid AND slug ~ '^scale-team-[0-9]+$'
        """,
        organization_id,
    )
    # Everyone sits in one team; every third member also in a second one.
    await conn.execute(
        """
        INSERT INTO login_group_members (id, user_id, group_id, role, is_active, joined_at)
        SELECT uuidv7(), u.user_id, g.group_id,
               CASE WHEN u.n = g.t THEN 'ADMIN' ELSE 'MEMBER' END::grouprole, true, now()
        FROM scale_users u
        JOIN scale_teams g
          ON g.t = 1 + (u.n - 1) % $1::int
          OR (u.n % 3 = 0 AND g.t = 1 + (u.n * 7) % $1::int)
        ON CONFLICT DO NOTHING
        """,
        teams,
    )
