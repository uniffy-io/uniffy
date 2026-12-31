"""Uniffy process entrypoint."""

from dotenv import load_dotenv

from uniffy.cli.root import root


def main() -> None:
    load_dotenv()
    root(prog_name="python -m uniffy")


if __name__ == "__main__":
    main()
