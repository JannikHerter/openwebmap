# Security

Please report security holes privately with GitHub's
[Report a vulnerability](https://github.com/JannikHerter/openwebmap/security/advisories/new)
(Security → Advisories) instead of opening a public issue. Say what somebody could do with it and
how to reproduce it. An incomplete report is welcome too.

**We aim to answer within 7 days.** One person looks after this project in their free time, so
there is no fixed time for a repair. We tell you what we found and when the repair is out, and ask
you to keep the hole private until then. If you like, the advisory names you as the finder.

Repairs go into the `main` branch, openwebmap.org and the next Android release. There are no
older versions that still get them.

Relevant areas: the gateway configuration (`infra/caddy`), handling of untrusted text from
traffic feeds (must never be rendered as HTML), and anything that could leak user locations.
Please test on your own copy, not on openwebmap.org, whatever could slow it down or touch other
people's data.
