This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Security & Distributed Rate Limiting Environment Variables

See `.env.example` for a ready-to-copy template (never commit real secrets). All security variables are strictly server-side (`NEXT_PUBLIC_` must never be used):

| Variable | Required | Description | Example / Placeholder |
| --- | --- | --- | --- |
| `UPSTASH_REDIS_REST_URL` | Production | HTTPS REST URL for shared Upstash Redis rate limiting and AI budgets | `https://your-upstash-instance.upstash.io` |
| `UPSTASH_REDIS_REST_TOKEN` | Production | Upstash Redis REST token paired with `UPSTASH_REDIS_REST_URL` | `replace-with-your-upstash-redis-rest-token` |
| `MARKTICKR_ADMIN_TOKEN` | Production | Owner authentication secret (`>= 32` chars, distinct from `CRON_SECRET`) | `replace-with-random-32-plus-char-admin-secret` |
| `MARKTICKR_IP_HASH_SALT` | Production | Single stable HMAC salt (`>= 32` chars) shared across all Vercel instances | `replace-with-random-32-plus-char-ip-hash-salt` |
| `MARKTICKR_AI_DISABLED` | Optional | Emergency AI kill switch (`"true"` or `"1"` disables uncached AI calls) | `false` |
| `MARKTICKR_AI_DAILY_MAX_REQUESTS` | Optional | Daily global AI request budget (default `1500`) | `1500` |
| `MARKTICKR_AI_DAILY_MAX_TOKENS` | Optional | Daily global AI token budget (default `2000000`) | `2000000` |
| `MARKTICKR_AI_DAILY_MAX_USD` | Optional | Daily global AI USD budget cap (default `5.00`) | `5.00` |
| `UPSTOX_PRIVATE_MODE` | Local Dev Only | Explicit flag (`"true"`) to enable private Upstox feed in local dev only | `false` |
| `UPSTOX_ANALYTICS_TOKEN` | Local Dev Only | Read-only Upstox Analytics Token (never used in production or exposed client-side) | `""` |
