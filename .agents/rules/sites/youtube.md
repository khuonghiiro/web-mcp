<!-- web-to-mcp:managed -->
# www.youtube.com

Resolve exact hostname in .agents/sites.json and read .agents/skills/youtube-project/SKILL.md to select youtube:* skills. Use youtube:api-<task> when API is verified without CAPTCHA; use youtube:browser-<task> when CAPTCHA/verification is required or user requests UI. Refresh expired auth via youtube:auth. Keep secrets and sessions strictly in gitignored artifacts/www.youtube.com/.
