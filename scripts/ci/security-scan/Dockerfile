# The scanners of scripts/ci/security-scan/scan.sh, by digest. Nothing is built from this file: it is
# where Dependabot looks, which keeps tag and digest up to date.
# From Docker Hub where there is a choice: Dependabot sees a release's date there and waits a week
# (three hijacked versions of Trivy in March 2026 were found within days). ghcr.io has no dates, so
# look at zizmor's release before you merge a new one.
FROM ghcr.io/zizmorcore/zizmor:1.33.1@sha256:ecd3ffe6158de1322e05a044ed43749bee12b1dccb7e1a7859bc6ac4b2a1c516 AS zizmor
FROM koalaman/shellcheck:v0.12.0@sha256:58f379f5dc85dd049c9795f66706745f7cf9c8638f5149f4a5b87c0d42de4149 AS shellcheck
FROM aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36 AS trivy
