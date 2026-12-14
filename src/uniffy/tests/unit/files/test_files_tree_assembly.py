"""Linking a flat folder set into the files tree: roots, the hidden-parent graft, totals, protos."""

from uuid import UUID

from uniffy_proto.common.v1.common_pb import AccessMode as ProtoAccessMode

from uniffy.core.models.files.folder import Folder
from uniffy.core.types import AccessMode, generate_id
from uniffy.domains.files.converters import files_tree_to_proto
from uniffy.domains.files.folders.tree_reads import (
    FolderBranch,
    link_branches,
    roll_up_totals,
    walk,
)

ORG = generate_id()
OWNER = generate_id()


def _branches(*specs: tuple[str, str | None]) -> dict[str, FolderBranch]:
    """Branches by name from ``(name, parent name)``; an unlisted parent is a hidden folder."""
    ids = {name: generate_id() for name, _ in specs}
    hidden: dict[str, UUID] = {}
    branches: dict[str, FolderBranch] = {}
    for name, parent in specs:
        parent_id = None
        if parent is not None:
            parent_id = ids.get(parent) or hidden.setdefault(parent, generate_id())
        folder = Folder(
            id=ids[name],
            organization_id=ORG,
            owner_id=OWNER,
            name=name,
            parent_id=parent_id,
            access_mode=AccessMode.OWNER_ONLY,
        )
        branches[name] = FolderBranch(folder, AccessMode.OWNER_ONLY)
    return branches


def _by_id(branches: dict[str, FolderBranch]) -> dict[UUID, FolderBranch]:
    return {branch.folder.id: branch for branch in branches.values()}


def _names(branches: list[FolderBranch]) -> list[str]:
    return [branch.folder.name for branch in branches]


def test_roots_keep_folder_order_and_children_hang_under_their_parent() -> None:
    named = _branches(("a", None), ("a1", "a"), ("a2", "a"), ("b", None), ("a1x", "a1"))

    roots = link_branches(_by_id(named), None, graft_hidden_parents=True)

    assert _names(roots) == ["a", "b"]
    assert _names(named["a"].folders) == ["a1", "a2"]
    assert _names(named["a1"].folders) == ["a1x"]
    assert _names(walk(roots)) == ["a", "a1", "a1x", "a2", "b"]
    assert not any(branch.present_as_root for branch in named.values())


def test_a_folder_under_a_hidden_parent_is_grafted_after_the_real_roots() -> None:
    named = _branches(("z", None), ("shared", "hidden"), ("inside", "shared"))

    roots = link_branches(_by_id(named), None, graft_hidden_parents=True)

    assert _names(roots) == ["z", "shared"]
    assert named["shared"].present_as_root
    assert not named["inside"].present_as_root
    assert _names(walk(roots)) == ["z", "shared", "inside"]


def test_without_the_graft_a_hidden_parent_drops_its_subtree() -> None:
    named = _branches(("mine", None), ("shared", "hidden"), ("inside", "shared"))

    roots = link_branches(_by_id(named), None, graft_hidden_parents=False)

    assert _names(walk(roots)) == ["mine"]
    assert not named["shared"].present_as_root


def test_a_requested_root_returns_only_its_subtree() -> None:
    named = _branches(("top", None), ("child", "top"), ("grandchild", "child"), ("other", None))

    roots = link_branches(_by_id(named), named["top"].folder.id, graft_hidden_parents=False)

    assert _names(walk(roots)) == ["child", "grandchild"]


def test_a_parent_cycle_is_never_reached() -> None:
    named = _branches(("root", None), ("loop a", None), ("loop b", None))
    named["loop a"].folder.parent_id = named["loop b"].folder.id
    named["loop b"].folder.parent_id = named["loop a"].folder.id

    roots = link_branches(_by_id(named), None, graft_hidden_parents=True)

    assert _names(walk(roots)) == ["root"]


def test_sizes_sum_up_the_tree_and_counts_stay_per_folder() -> None:
    named = _branches(("a", None), ("a1", "a"), ("a1x", "a1"), ("a2", "a"))
    roots = link_branches(_by_id(named), None, graft_hidden_parents=True)
    totals = {
        named["a"].folder.id: (1, 5),
        named["a1"].folder.id: (2, 30),
        named["a1x"].folder.id: (120, 360),
    }

    roll_up_totals(walk(roots), totals)

    assert [(named[n].child_count, named[n].size_bytes) for n in ("a", "a1", "a1x", "a2")] == [
        (3, 395),
        (3, 390),
        (120, 360),
        (0, 0),
    ]


def test_protos_carry_counts_and_withhold_a_hidden_parent() -> None:
    named = _branches(("top", None), ("shared", "hidden"), ("inside", "shared"))
    named["shared"].access_mode = AccessMode.OPEN_TO_ORG
    roots = link_branches(_by_id(named), None, graft_hidden_parents=True)
    roll_up_totals(walk(roots), {named["inside"].folder.id: (3, 21)})

    top, shared = files_tree_to_proto(roots)

    assert (top.name, top.child_count, top.size_bytes) == ("top", 0, 0)
    assert not shared.has_field("parent_id")
    assert (shared.child_count, shared.size_bytes) == (1, 21)
    assert shared.access_mode == ProtoAccessMode.OPEN_TO_ORG
    (inside,) = shared.children
    assert inside.parent_id == str(named["shared"].folder.id)
    assert (inside.is_folder, inside.child_count, inside.size_bytes) == (True, 3, 21)
    assert not inside.children


def test_a_deep_chain_converts_without_recursion() -> None:
    depth = 5000
    specs = [("level 0", None)] + [(f"level {n}", f"level {n - 1}") for n in range(1, depth)]
    named = _branches(*specs)
    roots = link_branches(_by_id(named), None, graft_hidden_parents=True)
    roll_up_totals(walk(roots), {named[f"level {depth - 1}"].folder.id: (1, 9)})

    (node,) = files_tree_to_proto(roots)

    levels = 1
    while node.children:
        (node,) = node.children
        levels += 1
        assert node.size_bytes == 9
    assert levels == depth
