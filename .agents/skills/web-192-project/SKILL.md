---
name: web-192:project
description: "Route 192.168.32.109 tasks between reusable local API execution and browser UI workflows."
---

<!-- web-to-mcp:managed -->
# web-192:project

Website: https://192.168.32.109/ (exact hostname scope).

Namespace `web-192:*` provides task-specific API and browser skills for `192.168.32.109`.

- [web-192:auth](../web-192-auth/SKILL.md): Initialize or refresh local authentication for 192.168.32.109; use on fresh clones or expired sessions.
- [web-192:api](../web-192-api/SKILL.md): Inspect endpoints, inherited parameter groups, and reusable API execution for 192.168.32.109.
- [web-192:browse](../web-192-browse/SKILL.md): Operate 192.168.32.109 directly in the logged-in browser when UI mode is requested or API is gated by CAPTCHA.

Fresh clone or expired auth: start with [web-192:auth](../web-192-auth/SKILL.md). Shared contracts: [API & parameter groups](references/api.json), [UI workflows](references/browser.json), [compact session index](references/observations.json). Local credentials/captures: `artifacts/192.168.32.109/<session>/`.

When adding captures, use a new session name; the generator merges endpoints, deduplicates shared parameters into `parameterGroups`, and keeps `observations.json` compact. Update `references/tasks.json` only with verified evidence and run `knowledge --name <session> --domain 192.168.32.109`.
