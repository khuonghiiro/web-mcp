---
name: youtube:api
description: "Inspect endpoints, inherited parameter groups, and reusable API execution for www.youtube.com."
---

<!-- web-to-mcp:managed -->
# youtube:api

Website: https://www.youtube.com/ (exact hostname scope).

Read [youtube:auth](../youtube-auth/SKILL.md) if local auth is missing or expired. Read [API contract](../youtube-project/references/api.json); endpoints inherit shared query/header/form parameters via `parameterGroup` from `parameterGroups` to avoid duplicate definitions.
- `localOnly` / `local-credential`: values must be loaded from the latest local session under `artifacts/www.youtube.com/`, never from Git.
- `tuple`: positional array elements; `decodedJson`: nested JSON encoded inside a string. Send concrete payload values, not schema objects.
- `required: unknown`: single-capture observation does not prove required status.
- Check task skills in [skills.json](../youtube-project/references/skills.json) for verified parameter positions, dependent configurations (e.g., model vs count/aspect/duration), and reusable follow-up calls.
- On auth expiry, switch to [youtube:auth](../youtube-auth/SKILL.md) to refresh cookies/tokens from the browser. On CAPTCHA / `PUBLIC_ERROR_UNUSUAL_ACTIVITY`, switch to the task's browser skill.
