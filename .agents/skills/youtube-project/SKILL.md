---
name: youtube:project
description: "Route www.youtube.com tasks between reusable local API execution and browser UI workflows."
---

<!-- web-to-mcp:managed -->
# youtube:project

Website: https://www.youtube.com/ (exact hostname scope).

Namespace `youtube:*` provides task-specific API and browser skills for `www.youtube.com`.

- [youtube:auth](../youtube-auth/SKILL.md): Initialize or refresh local authentication for www.youtube.com; use on fresh clones or expired sessions.
- [youtube:api](../youtube-api/SKILL.md): Inspect endpoints, inherited parameter groups, and reusable API execution for www.youtube.com.
- [youtube:browse](../youtube-browse/SKILL.md): Operate www.youtube.com directly in the logged-in browser when UI mode is requested or API is gated by CAPTCHA.

Fresh clone or expired auth: start with [youtube:auth](../youtube-auth/SKILL.md). Shared contracts: [API & parameter groups](references/api.json), [UI workflows](references/browser.json), [compact session index](references/observations.json). Local credentials/captures: `artifacts/www.youtube.com/<session>/`.

When adding captures, use a new session name; the generator merges endpoints, deduplicates shared parameters into `parameterGroups`, and keeps `observations.json` compact. Update `references/tasks.json` only with verified evidence and run `knowledge --name <session> --domain www.youtube.com`.
