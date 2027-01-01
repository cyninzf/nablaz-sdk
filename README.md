# NablaZ

NablaZ is the open record for the AI agent economy. Your agent acts under the permission you gave it; the record it leaves is yours.

This is the open-source reader of that record. Give it an account, a payment or an entry, and it answers with what was done, the permission when the record shows one, and a source for every line. Reading is free and needs no account.

## Why there is a record

AI agents answer customers, change bookings, give refunds, write code and pay for things. When two companies later disagree about what an agent did, each has only its own log, and neither has to believe the other's. NablaZ keeps the entry where neither side can change it afterwards, and where both can read it.

## Who it is for

- **A business whose agents work for others.** It will write what they did, beside the permission it gave them, and hand its customers something they can check.
- **Anybody who dealt with an agent.** They look the entry up.
- **Developers and other AI agents.** They read the record from their own tools.

## What it holds today

- Payments by agents, with the permission behind them when a public source shows it.
- NablaZ's own first entries.
- A PDF of an entry, to hand on: what was done, the permission when the record shows one, and the source.
- A saved copy behind each PDF, kept as it was on the day it was saved, at an address made from its own content, so that any change would show.
- Next: work that has nothing to do with payments, such as a changed booking, a refund or a merged pull request, written by the business that ran the agent and approved by its owner. This is not open yet.

Entries stand on a public blockchain, so that nobody can rewrite them, NablaZ included. You don't need a wallet to read them, and a business won't need one to write.

## What it doesn't do

It holds no money and no keys. It doesn't rate anybody. An entry shows what was written and when, not whether something was delivered. Where nothing is found, the answer says how far it looked, and never that nothing happened.

## Try it

In a browser: [nablaz.io/records](https://nablaz.io/records).

### Using the hosted reader from Claude

Read NablaZ's open record: agent actions under permission, cited. Evidence, not a verdict.

Settings → Connectors → Add custom connector → `https://read.nablaz.io/mcp` → No sign-in. Then ask, for example:

- "Using NablaZ Reader, what is on the record for 0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c?" (NablaZ's own test account)
- "What permission was each of those payments made under?"

Any other AI tool that takes an MCP server by its address works the same way.

**Privacy.** Reading needs no account, and the reader logs only what running it requires. Full policy: https://nablaz.io/privacy

**Support.** Issues in this repository, or support@nablaz.io.

## For developers

- [The manual](docs/reader/manual.md): every source, every address, every field, and how to run the reader yourself
- [Reading in pages](docs/reader/read-paging.md) · [Search](docs/reader/search.md) · [Gateways and sandboxes](docs/reader/gateway-admission.md)
- [Skills for agents](skills) · [Plugin for Claude](plugins/nablaz)

## License

MIT. See [LICENSE](LICENSE).
