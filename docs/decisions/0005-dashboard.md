# ADR 0005 — Dashboard: node:http + static vanilla JS, loopback only, read-only

Status: accepted (2026-12-10)

## Decision
- No React/Vite: the dashboard renders a handful of lists and detail views from a read-only JSON API. A ~20 KB vanilla module keeps the package small and avoids a frontend toolchain.
- Binds `127.0.0.1` on a chosen or random port. Access token (32 random bytes) printed once in the URL; first request exchanges it for an `HttpOnly; SameSite=Strict` cookie. Host header must be `127.0.0.1:<port>` or `localhost:<port>` (DNS-rebinding guard); any `Origin` header other than the same origin is rejected.
- Strict CSP (`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`.
- Only GET. IDs are validated against `^[A-Za-z0-9_.-]{1,128}$` and resolved inside the managed store.
- All text inserted with `textContent`; never `innerHTML` with data.
