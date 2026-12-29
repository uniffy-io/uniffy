---
title: "Modern Python is not that slow"
description: "Python got faster, and the slow parts around it were rewritten in Rust. We measured new Python versions, orjson, Granian, uv, and Ruff to see how much of the old reputation still holds."
publishedAt: 2026-12-29
author: team
tags: [Engineering, Python, Performance]
accent: green
draft: false
---

The Python that people call slow is usually not the Python you would install today.

Two things changed. The language itself got faster. And the slow parts around it now have replacements, mostly written in Rust. That covers the web server, the JSON library, the package installer, and the linter.

Every backend team has one person who wants to rewrite everything in Rust. Good news for them: it already happened. Somebody else did the work, and you can install it from PyPI.

You still write plain Python. A lot of the heavy work just happens somewhere else.

We use these tools in our own backend, on Python 3.14. We did not want to repeat numbers from project pages, so we measured them ourselves. The machine has a server CPU from 2014, so a recent laptop should do better.

## The language got faster

Python 3.11 was the big jump. The Python team measured it at [1.25 times the speed of 3.10](https://docs.python.org/3/whatsnew/3.11.html) on average, and later versions kept adding to that.

We ran four small scripts on every version from 3.10 to 3.15. They build objects, call functions, split text, and loop over numbers. They use no libraries.

| Script | 3.10 | 3.15 |
| --- | --- | --- |
| Building objects | 206 ms | 125 ms |
| Calling functions | 82 ms | 39 ms |
| Splitting text | 13 ms | 11 ms |
| Looping over numbers | 56 ms | 46 ms |

That is about 1.5 times faster overall, and we did not change a line of code. Function calls got twice as fast. The number loop gained the least, and it is still the kind of work where C or Rust wins by a lot.

There is also a JIT compiler now. It is experimental, and on Linux it adds [another 7 to 8 percent](https://docs.python.org/3/whatsnew/3.15.html). Nice to have, but not a reason to change your plans.

## Somebody already rewrote it in Rust

JSON is a good first example, because every web API spends time on it. [orjson](https://github.com/ijl/orjson) does the same job as the built in `json` module, in Rust. We gave both a 60 KB response with 200 chat messages.

| Task | json | orjson |
| --- | --- | --- |
| Write | 0.66 ms | 0.07 ms |
| Read | 0.77 ms | 0.33 ms |

Writing is about ten times faster and reading is a bit more than twice as fast. The one surprise is that orjson gives you bytes instead of text. Put it behind one small function and the rest of your code will not notice.

The same thing happened in other places. [Pydantic](https://docs.pydantic.dev/latest/) checks your data with a core written in Rust. [asyncpg](https://github.com/MagicStack/asyncpg) talks to PostgreSQL through compiled code. You import them like any other package and never see the difference in your own files.

## Granian, a web server in Rust

[Granian](https://github.com/emmett-framework/granian) runs the same apps as Uvicorn, but Rust handles the HTTP side. We gave each server one worker, one CPU core, and 64 open connections.

| Test | Uvicorn | Granian |
| --- | --- | --- |
| Tiny app, requests per second | 15,300 | 25,900 |
| FastAPI, requests per second | 4,100 | 4,100 |
| FastAPI, 99% done within | 163 ms | 27 ms |

The middle row is the honest one. With a real framework on one core, the server is no longer the slow part, so a faster server does not give you more requests. Even Rust has to wait for your Python to finish.

The last row is why we like it. The unlucky requests finish much sooner, and those are the ones users complain about. Granian can also use a second core for the HTTP work. When we allowed that, FastAPI went up to 5,900 requests per second and Uvicorn stayed at 4,000.

Look at the 4,100 again. That is one core of an old CPU, and it adds up to about 350 million requests a day. This endpoint never touches a database, so a real one will do less. Still, very few apps are slow because Python cannot answer fast enough.

## uv and Ruff fixed the daily work

Speed is also how long you sit and wait while you work. For years this was the worst part of Python. You had one tool for versions, one for environments, one for packages, and another for lock files.

[uv](https://docs.astral.sh/uv/) replaces all of them with a single program. We used it to install the six Python versions for the test above with one command. Then we compared it with pip on a normal web project of 41 packages.

| Install | pip | uv |
| --- | --- | --- |
| First time | 32 s | 14 s |
| Again, from cache | 17 s | 0.3 s |

Part of that gap is a shortcut. pip compiles the files while it installs them, and uv leaves that for the first run. When we told uv to compile too, it took 3.3 seconds. That is still five times faster.

Put your app in `main.py`, and a new project is four commands:

```bash
uv init --python 3.15 shop
cd shop
uv add fastapi granian orjson
uv run granian --interface asgi main:app
```

[Ruff](https://docs.astral.sh/ruff/) did the same for linting. Yes, it is also written in Rust.

We pointed it at the Django source code, which is about 520,000 lines. Ruff took 0.2 seconds. Flake8 took about 15 with the same groups of rules.

A check that fast can run every time you save a file.

## What a faster Python will not fix

Most slow requests are not busy. They are waiting in line.

We saw this in one of our own load tests, with 200 simulated users in a chat app. Every new message made the server ask the database the same question 200 times, once for each person. Can this user see it? The database connections ran out, and opening a channel took 9.2 seconds.

We changed the code to ask once for the whole group. Opening a channel then took 0.3 seconds. It was the same Python and the same server.

A rewrite in Rust would have hit the same wall. It would just have arrived sooner.

The other common line is behind one heavy task. An async server runs one piece of Python at a time, so a slow calculation makes everyone else wait. The usual advice is to move it to a thread. That works for some libraries and does nothing for others.

When we hashed a password in a thread, the delay for other requests fell from 407 ms to 1 ms. When we merged a large document in a thread, it only went from 194 ms to 169 ms. That library holds on to the **GIL**, the lock that lets one thread run Python at a time. Work like that belongs in a separate process.

Python now has an official build [without that lock](https://docs.python.org/3/howto/free-threading-python.html). Some libraries are not ready for it, and normal code runs 1 to 8 percent slower on average. We still use the standard build.

## When we would not use Python

If your product is the calculation, like a video encoder or a game engine, write that part in something else. You can still call it from Python. That is how orjson, Pydantic, and Granian work.

For a normal web app, try the small things before you plan a rewrite. Upgrade Python, swap the JSON library, and count how often you ask the database the same question. If it is still slow after that, you will at least know which part deserves the Rust. You also know who to ask.
