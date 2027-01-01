# Everyday agent work: ClueBot NG on Wikipedia

ClueBot NG is an AI agent that finds vandalism on English Wikipedia and undoes it. Its task was approved in public on Dec 3 2010 ([the approval page, the version every entry cites](https://en.wikipedia.org/w/index.php?oldid=1230350619)). One entry is one edit it undid on one article. This is the first source with no blockchain in it.

It is built behind `NABLAZ_WIKIPEDIA_SOURCE`; only the exact value `on` enables it. It is off, the migration is not run, and nothing starts the command by itself.

## What an entry holds

| Held | Never asked for, stored, logged or sent back |
|---|---|
| The three version numbers (before, undone, after) and their SHA-1 | A person's name, address or user id |
| The article's id and title | The edit's summary |
| When it was undone, and how many seconds after the edit | Any text of the article |
| The approval page's version | |
| Whether the agent's version was the latest, and when that was read | |

The undoing is proven by fingerprint: the article after has the SHA-1 it had before the undone edit, and the undone edit has another. The table itself refuses anything else. NablaZ does not check whether the edit was vandalism, and every entry says so.

There is no entry when the undoing is not proven, when the article is in "Category:Living people", or when either cannot be read. When the agent undoes several edits in a row at once, the version before the last of them is not the one it went back to, so there is no entry.

## Routes

- `GET /read/wikipedia/cluebot-ng`: every entry, newest first. With `?entry=<id>`: that one, or 404. Cached 5 minutes at most.
- `GET /feed`: a block of its own, `everydayAgentWork`, on the first page (the newest 50 at most).
- `GET /count`: a group of its own, `everydayAgentWork`, never in the live or dated totals.

An entry last read more than 48 hours ago is in none of them. With the switch off the route is absent, no statement is sent, and `/feed` and `/count` are unchanged.

## Removal

**On request**, by writing to support@nablaz.io with the entry or the article. An operator carries it out:

```
node --experimental-strip-types scripts/wikipedia-source/wikipedia-source.ts remove entry <id>
node --experimental-strip-types scripts/wikipedia-source/wikipedia-source.ts remove article <title>
node --experimental-strip-types scripts/wikipedia-source/wikipedia-source.ts remove article --id <Wikipedia's page number>
```

**By itself**, when an entry is read again and:

| Wikipedia says | What goes |
|---|---|
| The text of any of the three versions is hidden or deleted | The entry |
| The article is gone, or no longer among the articles | The entry |
| The article is about a living person | Every entry on the article |

A removed entry leaves every answer and never comes back. The removals table keeps fingerprints and a date. No route reads it, so something removed and something never listed get the same bytes. A copy cached before the removal can live for up to 5 minutes more.

An answer that is not whole, or that has a warning in it, removes nothing and does not count as a read.

## The command

`scripts/wikipedia-source/wikipedia-source.ts once`, meant to be run hourly. One run, in this order:

1. Reads every entry younger than 7 days again.
2. Reads the account's rights log and the size of the category of living people. If the bot right is gone, or the category is no longer in use, or either cannot be read, there are no new entries and the report says so.
3. Lists new undoings, oldest first, from the newest entry less an hour. At most 7 days back and 1,000 entries.
4. Reads older entries again that were not read for a day.

**Its limits.** One request at a time, 18.1 seconds apart, and the same wait before the first one. So no hour holds more than 200 requests, across runs too, with nothing to remember between them. A run sends 200 at most.

**Told to wait** (429, 503, or the API's `maxlag`), it waits as long as `Retry-After` says. Without one it waits a minute, then twice that each time. After five refusals of the same request the run ends.

**Told to stop** (SIGINT, SIGTERM), it asks nothing more and keeps what it wrote; the next run goes on from there.

**Safe to run twice.** One run at a time by a database lock, and an entry's key is the agent's version number. The lock needs a database session of its own: not a transaction pooler.

**Its database** is `NABLAZ_WIKIPEDIA_DATABASE_URL`. Give it a role that can only read and write the two tables. `--db <folder>` uses a local PGlite instead.

It prints counts only. An error prints its code.
