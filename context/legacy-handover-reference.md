# Legacy v0.5 Reference Summary

- Previously proven locally at `D:\Documents\Shawarma\wrapped-bot-v0.5-modifiers` on Node.js v24.18.0 (`express` + `node:sqlite` + Cloudflare Quick Tunnel).
- Proven technical chain: `Customer WhatsApp -> Meta Cloud API -> Webhook -> Backend -> SQLite -> Interactive Buttons/Lists -> Order Number + Receipt`.
- Upgraded in this repository to:
  1. **Cloudflare Workers + D1** (always-on cloud hosting, zero laptop dependency).
  2. **Run-based model** (`runs` + `run_pickup_slots` with 200-wrap capacity and atomic concurrency protection).
  3. **Full updated menu** (added `Shawarma Over Rice $7.00` and 5 `$1.00` drinks: Coca-Cola, Sprite, Fanta, Suci, Heaven and Earth).
  4. **Take App / Pasan-style Mobile Web Menu + Admin POS** (`GET /` web order builder + `GET /admin` dashboard with payment proof viewer, manual order entry, thermal receipts/labels, and CSV export).
  5. **New Dedicated SIM Number** for WhatsApp Cloud API (eliminates Meta Coexistence risk on existing numbers).
