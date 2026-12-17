---
"proofofheart-frontend": patch
---

Harden security: maintenance bypass is now a server-signed HttpOnly cookie with a server-only allowlist, uploaded images are checked by their bytes rather than the browser MIME type, metrics tokens are compared in constant time from one shared helper, and only transport failures (not contract errors that mention "timeout") are treated as connection errors.
