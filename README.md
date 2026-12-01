# AttendEase API

Express, TypeScript, and Prisma API for AttendEase.

## Local development

Requires Node.js 20+ and npm.

```powershell
npm ci
Copy-Item .env.example .env
npm run db:push
npm run dev
```

By default, the API listens on all interfaces on port `4000` and prints its
localhost URL and detected LAN IPv4 URLs when it starts. To bind only to a
specific PC IPv4 address, set `HOST` in `.env`, or in PowerShell before starting:

```powershell
$env:HOST = "192.168.1.20" # replace with the PC's IPv4 address from ipconfig
npm run dev
```

The default `HOST=0.0.0.0` is recommended for most local development. Use the
PC's LAN URL from the startup output on a phone or another computer on the same
Wi-Fi. If Windows Firewall prompts, allow Node.js on your private network.

There are two ways to open it:

1. On this laptop, use `http://localhost:4000`.
2. From a phone or another computer on the same Wi-Fi, use the LAN URL printed
   at startup, such as `http://192.168.1.20:4000`.

For the Expo app, put the LAN URL in `attendease-mobile/.env` as
`EXPO_PUBLIC_API_URL`, then restart Expo. Run tests with `npm test`; run a
production build with `npm run build`.

Teachers' submitted attendance appears in the administrator dashboard's
approval queue. Students see attendance records and receive notifications only
after an administrator approves the report.

## Deploy to Render

Create a Render Blueprint using this directory as the repository root and
`render.yaml` as the Blueprint file. It creates a Node web service, a persistent
disk mounted at `/var/data`, and a SQLite database at
`/var/data/attendease.db`. The web service needs a paid Render instance because
persistent disks are not available on free web services. Keep the service at
one instance when using SQLite.

The start command applies the Prisma schema to the configured database before
starting the API. Render generates `JWT_SECRET`; production startup fails if
either it or `DATABASE_URL` is missing, and rejects signing secrets shorter
than 32 characters. On the first start, the API creates an administrator using
`INITIAL_ADMIN_EMAIL`, `INITIAL_ADMIN_NAME`, and `INITIAL_ADMIN_PASSWORD`.
Provide a unique password of at least 12 characters in Render, then remove
`INITIAL_ADMIN_PASSWORD` after the first successful deploy. Later starts leave
the existing admin unchanged.

Do not run `npm run db:seed` in production: it deletes existing records and
creates demo accounts with a public default password.

`CORS_ORIGINS` is initially set to `https://attendease-web.onrender.com`. After
deploying the Expo web service, update it to that service's exact public origin
(or your custom domain) if the Render URL differs. Keep the URL origin-only,
without a trailing path.

The API health check is `GET /api/health`. Its base URL is available in the
Render service dashboard and is used by the mobile web build as
`EXPO_PUBLIC_API_URL`.

## Environment variables

| Variable | Required in production | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Prisma database URL; Render uses `file:/var/data/attendease.db` |
| `JWT_SECRET` | Yes | JWT signing secret, at least 32 characters |
| `INITIAL_ADMIN_EMAIL` | First deploy only | Email for the first administrator |
| `INITIAL_ADMIN_NAME` | First deploy only | Display name for the first administrator |
| `INITIAL_ADMIN_PASSWORD` | First deploy only | Unique password, at least 12 characters |
| `CORS_ORIGINS` | For browser clients | Comma-separated allowed web origins |
| `JWT_EXPIRES_IN` | No | Token lifetime; defaults to `12h` |
| `PORT` | No | HTTP port; defaults to `4000` |
| `EXPOSE_RESET_TOKEN` | No | Development-only password reset helper |
