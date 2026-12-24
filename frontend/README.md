# PlanPilot product frontend

This is the active PlanPilot product frontend. It maintains one complete UI:
the technology workspace under `/studio/*`.

Its routes, components, data adapters and visual tokens live in
`app/(technology)`, `components/technology`, `lib/technology` and
`styles/technology`. Material themes (`base`, `notebook`, `dark`) and accent
colors are appearance layers inside the same technology layout.

The root product route and post-login flow both enter `/studio/work`. Docker
Compose builds this directory only.
