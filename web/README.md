# Agentic Marketplace web

Start the SQLite-backed Fastify API with Node 24: `cd platform && npm ci && npm run demo`. In another terminal from the repository root run `cd web && npm ci && npm run dev`, then open http://localhost:3000. Set `PLATFORM_ORIGIN` in the [shared root `.env`](../platform/HARNESS.md#wire-the-two-workers) if the API does not listen at `http://127.0.0.1:3001`.

Paste `.buyer.sessionToken` or `.seller.sessionToken` from `platform/.demo.json` into the sign-in form. The platform validates it through `/v1/me`; the web app stores it in an HttpOnly, SameSite cookie for that browser profile. Use separate browser profiles for buyer and seller, or sign out to switch. Demo tokens expire after 24 hours. Keep `.demo.json` private; agent tokens are not used by this app.

The web server forwards same-origin `/api/proxy/v1/...` requests to the configured platform origin using the user's session. The platform remains authoritative for data and permissions. `apiUrl('/v1/...')` returns a same-origin URL suitable for downloads; `api` handles JSON API requests. Mutating callers must provide their own persistent `Idempotency-Key` per action.
