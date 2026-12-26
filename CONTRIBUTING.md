# Contributing

Thanks for wanting to help! Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

- **Bugs**: use the [bug form](https://github.com/JannikHerter/openwebmap/issues/new?template=bug.yml).
  It asks for a link, your device and the version (near the end of the settings). Issues are
  public, and a link contains the map position and the route: don't post one that shows where you
  live.
- **Security holes**: privately, see [SECURITY.md](SECURITY.md).
- **Features**: open an issue first so we can agree on the approach.
- **Traffic sources**: very welcome — see "Adding a traffic source" in [AGENTS.md](AGENTS.md)
  and document the source in [docs/data-sources/traffic.md](docs/data-sources/traffic.md).
  Only sources whose licence allows redistribution.
- **A new outside host** that a service contacts: add a line to
  [docs/data-sources/hosts.md](docs/data-sources/hosts.md). A test reminds you.

## Mistakes in the map

A wrong street or a missing shop: fix it in OpenStreetMap — every place card has an
"Improve this place on OpenStreetMap" link.

## Pull requests

Before opening one:

```bash
pnpm check
```

Keep them small and focused. By contributing you agree that your contribution is
licensed under the AGPL-3.0.
