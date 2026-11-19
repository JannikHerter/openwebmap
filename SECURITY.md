# Security

Please report security issues privately via GitHub's "Report a vulnerability"
(Security → Advisories) instead of opening a public issue. We'll respond as soon as we can.

Relevant areas: the gateway configuration (`infra/caddy`), handling of untrusted text from
traffic feeds (must never be rendered as HTML), and anything that could leak user locations.
