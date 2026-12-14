---
name: web-192:api
description: "Inspect endpoints, inherited parameter groups, and reusable API execution for 192.168.32.109."
---

<!-- web-to-mcp:managed -->
# web-192:api

Website: https://192.168.32.109/ (exact hostname scope).

Read [web-192:auth](../web-192-auth/SKILL.md) if local auth is missing or expired. Read [API contract](../web-192-project/references/api.json); endpoints inherit shared query/header/form parameters via `parameterGroup` from `parameterGroups` to avoid duplicate definitions.
- `localOnly` / `local-credential`: values must be loaded from the latest local session under `artifacts/192.168.32.109/`, never from Git.
- `tuple`: positional array elements; `decodedJson`: nested JSON encoded inside a string. Send concrete payload values, not schema objects.
- `required: unknown`: single-capture observation does not prove required status.
- Check task skills in [skills.json](../web-192-project/references/skills.json) for verified parameter positions, dependent configurations (e.g., model vs count/aspect/duration), and reusable follow-up calls.
- On auth expiry, switch to [web-192:auth](../web-192-auth/SKILL.md) to refresh cookies/tokens from the browser. On CAPTCHA / `PUBLIC_ERROR_UNUSUAL_ACTIVITY`, switch to the task's browser skill.
