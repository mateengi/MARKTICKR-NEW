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

## Automated Financial Statement Analysis Engine

MARKTICKR includes a deterministic 3-statement financial analysis engine (`src/lib/financialAnalysis/`), API endpoints (`/api/financials`, `/api/financials/export`), and multi-tab `.xlsx` export (`Statements`, `Ratios`, `YoY growth`, `Scores`, `Red flags`).

- **Altman Z-Score (Book-Equity Variant)**: Uses **Book Value of Equity** in the fourth term (`0.6 * Equity / Total Liabilities`) rather than Market Capitalization so the engine works strictly from Income Statement, Balance Sheet, and Cash Flow Statement inputs without external historical equity price series (`Safe > 3.0`, `Grey 1.8–3.0`, `Distress < 1.8`).
- **Scope Note**: Ratios and Altman Z suit industrial, manufacturing, retail, and non-financial corporates; banks, insurers, and asset-heavy utilities have structural differences (no COGS/inventory or regulated leverage).

### Red-Flag Rule Thresholds

| Rule ID | Trigger Threshold | Plain-English Alert |
| --- | --- | --- |
| `DSO_SPIKE` | `DSO(latest) > 1.15 * DSO(prior)` | Receivables days up >15%: revenue may be booked faster than cash arrives |
| `DIO_SPIKE` | `DIO(latest) > 1.20 * DIO(prior)` | Inventory days up more than 20%: slow sales or obsolete stock |
| `WEAK_CASH_CONVERSION` | `Operating Cash Flow / Net Income < 0.80x` | Operating cash flow is weak relative to accounting profit |
| `LOW_LIQUIDITY` | `Current Ratio < 1.00x` | Current ratio below 1: short-term liquidity risk |
| `LOW_INTEREST_COVERAGE` | `Operating Income / Interest Expense < 3.0x` | Interest coverage below 3x |
| `GROSS_MARGIN_DROP` | `Gross Margin(latest) < Gross Margin(prior) - 3.0 pp` | Gross margin fell more than 3 points |
| `NEGATIVE_FCF_FLIP` | `FCF(latest) < 0` and `FCF(prior) >= 0` | Free cash flow turned negative |
| `RECEIVABLES_OUTPACE_SALES` | `(Receivables_t / Receivables_{t-1}) > 1.25 * (Revenue_t / Revenue_{t-1})` | Receivables growing much faster than revenue |
| `ALTMAN_DISTRESS` | `Altman Z < 1.80` | Altman Z in the distress zone (below 1.8) |
