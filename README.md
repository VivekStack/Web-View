# Website View

Website View is a free web tool where anyone can enter a public website link and get an honest, easy-to-read report about that site.

- **No fake numbers:** If a source has no data or a key is missing, it shows **Not available**.
- **Fault-tolerant:** If one data source fails or times out, the rest of the report still loads.
- **Zero extra packages:** Built with Node.js 22+ and plain HTML, CSS, and JavaScript.
- **Private owner tools:** Google Search Console and Google Analytics 4 CSV files open directly in your browser and are never uploaded.

---

## 1. Requirements

- **Node.js 22 or newer** (check with `node -v`)
- No `npm install` needed (uses built-in Node.js modules only)

---

## 2. How to Get the Free API Keys

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Fill in the three free keys in `.env` (kept only on the server):

1. **`AHREFS_KEY` (Ahrefs Free Domain Rating API)**
   - Sign up for a free Ahrefs account at [https://ahrefs.com/](https://ahrefs.com/).
   - Go to **Account settings → API keys** and generate an API v3 key.
   - The `domain-rating-free` endpoint does not consume paid monthly units.

2. **`OPR_KEY` (Open PageRank API)**
   - Go to [https://openpagerank.keywordseverywhere.com/dashboard](https://openpagerank.keywordseverywhere.com/dashboard), sign in with your Keywords Everywhere API key, and mint a free OPR API key (30,000 domains/month). Note: old DomCop Open PageRank keys no longer work.
   - Register the single IPv4 address of the server that will call Open PageRank (your current IP while testing locally, or your server's static IP when online).

3. **`PAGESPEED_KEY` (Google PageSpeed Insights API v5)**
   - Open [Google Cloud Console](https://console.cloud.google.com/), create or select a project, and enable the **PageSpeed Insights API**.
   - Go to **APIs & Services → Credentials → Create credentials → API key**.
   - Restrict the key to the **PageSpeed Insights API** for safety.

> Note: Tranco popularity rank, RDAP registration dates, and the home page SEO check do not require API keys.

---

## 3. Run Locally

```bash
node server.js
```

Then open [http://localhost:3000](http://localhost:3000) in your browser.

To run the automated test suite:

```bash
node --test test.js
```

---

## 4. Data Source Usage Rules & Free Limits (Pre-Launch Checklist)

Review these rules before launching publicly:

| Data Source | Free Limits | Usage & Attribution Rules |
| --- | --- | --- |
| **Ahrefs Domain Rating** (`api.ahrefs.com/v3/public/domain-rating-free`) | Free endpoint (does not consume paid API units). | Must display **"Domain Rating by Ahrefs"** next to the score, linked to `https://ahrefs.com/`. Do not resell, repackage, or bulk-scrape to build a competing database. |
| **Open PageRank** (`openpagerank.keywordseverywhere.com`) | **30,000 domains/month**, **60 requests/minute**. | **Free key works from ONLY ONE registered IPv4 address** (you can change the registered IP at most once per week). This is a 0–10 Open PageRank score, NOT Moz DA or PA. |
| **Tranco** (`tranco-list.eu/api/ranks/domain/...`) | **Max 1 request per second** (enforced by a server queue in `server.js`). | This is a popularity rank, NOT a visitor count. Underlying lists include sources under Creative Commons licenses (some non-commercial such as CC BY-NC); check Tranco's terms if monetizing. |
| **RDAP** (`rdap.org/domain/...`) | Public registry lookup; avoid abusive bursts. | Returns official domain registration metadata. Some domain registries redact dates or rate-limit automated bursts. |
| **Google PageSpeed Insights v5** (`googleapis.com/pagespeedonline/v5/runPagespeed`) | **25,000 requests/day**, **400 requests/100 seconds** per Google Cloud project. | Loaded separately on the client because each mobile test can take 10–25 seconds. |
| **Home Page Fetch (`seo.js`)** | N/A (direct fetch of target site). | Only public domains allowed. Private/internal IPs and redirects to internal IPs are blocked. Max 2 MB HTML, 8s timeout. |

---

## 5. Putting It Online (Hosting Recommendations)

Because **Open PageRank's free key only works from one fixed IPv4 address** (and this app uses a 24-hour in-memory cache and 10 req/min rate limiter), choose a host with a **dedicated static IPv4** and an always-on process:

### Option A: Low-Cost VPS (Recommended — ~$4–$6/month)
Examples: **Hetzner Cloud** (CX22, ~€4/month) or **DigitalOcean Basic Droplet** ($4–$6/month).
- **Why it fits:** Gives you one fixed public IPv4 address for Open PageRank, keeps the 24-hour cache warm, and supports easy HTTPS with Caddy or Nginx.
- **Limits:** Fixed monthly bandwidth (typically 1–20 TB depending on provider) and single-server CPU/RAM (plenty for Node.js).

### Option B: Free Tier Host ($0/month)
1. **Oracle Cloud Always Free VM (AMD or ARM Ampere):**
   - **Pros:** Gives a real Linux VM with a static public IPv4 address (works with Open PageRank!) and no sleep timeout.
   - **Limits:** Strict free-tier capacity limits in some regions; requires a credit/debit card for identity verification on signup (no charge unless you upgrade).
2. **Render Free Web Service / Fly.io (with pay-as-you-go free allowance):**
   - **Limits:** Render's free tier spins down after 15 minutes of inactivity (wiping the 24h in-memory cache) and uses **shared/rotating outbound IPs**, which can break Open PageRank's single-IP rule.

### Basic Deployment Steps (Ubuntu VPS + Caddy HTTPS)
1. Install Node.js 22+ on the server.
2. Copy the project files (`server.js`, `seo.js`, `csv.js`, `app.js`, `index.html`, `package.json`) and create `.env` with your keys and `TRUST_PROXY=true`.
3. Register the VPS's public IPv4 address in your Open PageRank dashboard.
4. Run the app with `systemd` (or `pm2`) on `127.0.0.1:3000`.
5. Put **Caddy** in front as a reverse proxy for automatic free HTTPS:
   ```caddy
   yourdomain.com {
       reverse_proxy 127.0.0.1:3000
   }
   ```
   *(Make sure `TRUST_PROXY=true` is set in `.env` when behind Caddy/Nginx so the 10 req/min rate limiter reads each visitor's real IP via `X-Forwarded-For`.)*

---

## 6. Built-In Safety Protections

- Accepts only valid public domain names (rejects `localhost`, IPs, `.local`, `.internal`, credentials).
- Blocks private, loopback, link-local (`169.254.169.254`), CGNAT, and IPv4-mapped IPv6 addresses before connecting and on every redirect hop.
- Limits downloaded HTML to 2 MB and requests to 8 seconds.
- Renders all external text as plain text (`textContent`), never raw HTML, with a strict Content Security Policy.
- Limits each visitor IP to **10 API requests per minute** and caches results for **24 hours**.
