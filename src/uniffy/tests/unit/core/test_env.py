import pytest

from uniffy.core import env

NAME = "UNIFFY_TEST_VARIABLE"


def set_to(monkeypatch: pytest.MonkeyPatch, value: str | None) -> None:
    if value is None:
        monkeypatch.delenv(NAME, raising=False)
    else:
        monkeypatch.setenv(NAME, value)


@pytest.mark.parametrize(
    ("value", "expected"), [(None, "fallback"), ("", ""), (" secret ", " secret ")]
)
def test_text_keeps_an_empty_value_and_its_spaces(
    monkeypatch: pytest.MonkeyPatch, value: str | None, expected: str
) -> None:
    set_to(monkeypatch, value)
    assert env.text(NAME, "fallback") == expected


@pytest.mark.parametrize(
    ("value", "expected"), [(None, None), ("", None), ("  ", None), (" name ", "name")]
)
def test_optional_treats_a_blank_value_as_unset(
    monkeypatch: pytest.MonkeyPatch, value: str | None, expected: str | None
) -> None:
    set_to(monkeypatch, value)
    assert env.optional(NAME) == expected


@pytest.mark.parametrize(("value", "expected"), [(None, 7), ("", 7), (" 12 ", 12), ("-3", -3)])
def test_integer(monkeypatch: pytest.MonkeyPatch, value: str | None, expected: int) -> None:
    set_to(monkeypatch, value)
    assert env.integer(NAME, 7) == expected


@pytest.mark.parametrize(("value", "expected"), [(None, 0.5), (" ", 0.5), ("2", 2.0), ("0.05", 0.05)])
def test_number(monkeypatch: pytest.MonkeyPatch, value: str | None, expected: float) -> None:
    set_to(monkeypatch, value)
    assert env.number(NAME, 0.5) == expected


@pytest.mark.parametrize("default", [True, False])
@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, None),
        ("", None),
        ("1", True),
        ("TRUE", True),
        (" yes ", True),
        ("on", True),
        ("0", False),
        ("False", False),
        ("no", False),
        ("off", False),
    ],
)
def test_flag(
    monkeypatch: pytest.MonkeyPatch, value: str | None, expected: bool | None, default: bool
) -> None:
    set_to(monkeypatch, value)
    assert env.flag(NAME, default) is (default if expected is None else expected)


@pytest.mark.parametrize(
    ("value", "expected"), [(None, ()), ("", ()), (" , ", ()), (" a, b ,,c", ("a", "b", "c"))]
)
def test_items(
    monkeypatch: pytest.MonkeyPatch, value: str | None, expected: tuple[str, ...]
) -> None:
    set_to(monkeypatch, value)
    assert env.items(NAME) == expected


@pytest.mark.parametrize(
    "read",
    [
        lambda: env.integer(NAME, 1),
        lambda: env.number(NAME, 1.0),
        lambda: env.flag(NAME, True),
    ],
    ids=["integer", "number", "flag"],
)
def test_a_wrong_value_is_named_but_never_quoted(monkeypatch: pytest.MonkeyPatch, read) -> None:
    monkeypatch.setenv(NAME, "hunter2")

    with pytest.raises(env.EnvironmentValueError, match=NAME) as refused:
        read()

    assert "hunter2" not in str(refused.value)
    # Callers with a documented fallback catch the ordinary error.
    assert isinstance(refused.value, ValueError)
