# BetBurger API

A tool for the test phase (milestones M1–M3). It answers one question with measurements:
can the BetBurger API reliably deliver the opportunities where Betano/Stoiximan beats Pinnacle?

It polls BetBurger's API, keeps every response as evidence, and reports:

- **Delivery completeness**: did each search receive everything BetBurger had for the filter? The API has no page
  parameter and returns at most 30 results per request. When a page comes back full, the tool asks again with
  `excluded_bets[]`, and uses BetBurger's own `totalByFilter` (surebets) to tell whether anything was left.
- **Timing**: API response time; how old an opportunity was when first received (from BetBurger's `created_at`); how
  long opportunities last; how many were seen in a single request only.
- **Reliability**: success rate, errors by type (401/402/429/5xx/timeouts), gaps, duplicates, invalid records, and
  a check of each surebet's and valuebet's percent against its own odds.
- **Spot checks**: a person compares Pinnacle (or Sportmarket) with Betano/Stoiximan on the websites. The tool
  computes Pinnacle's fair price and records whether BetBurger showed the opportunity. This gives an estimated miss rate.

What it cannot do: prove that BetBurger receives 100% of Pinnacle's odds. That needs Pinnacle's own data feed
(the optional M7). The report says so rather than estimating.

## Running the BetBurger test

1. On betburger.com, create the filters:
   - **Valuebets V2**: Reference Odds = Pinnacle (no-vig); bookmaker = the client's Betano or Stoiximan. One filter for prematch, one for live.
   - **Surebets**: Pinnacle with Betano/Stoiximan. Prematch and live.
2. In the tool: **Settings** → enter each filter ID, enable the feeds, and set the request budget.
   - Use 800/hour (Prematch plan) or 2,000/hour (Live plan), from BetBurger's terms 2.13, unless BetBurger confirms
     another limit in writing. Exceeding it can get the account blocked with no refund.
3. **Status** → paste the API token, then **Start polling**.
   - The token changes with every BetBurger session. If the banner says the token was rejected, paste the new one.
4. Over the 7 days, do spot checks on the **Spot checks** page, at different times and in different sports, prematch and live.
5. **Report** → choose the period, read the numbers, and download the JSON/CSV files for the written report.
   "How each number is measured" in the report lists every definition.

BetBurger's terms allow API data for the account holder's own use only. Don't pass raw data to anyone else without
BetBurger's written permission.

The API reference is public: https://rest-api-pr.betburger.com/v3/api-docs (prematch) and
https://rest-api-lv.betburger.com/v3/api-docs (live).

### Polling integrity

A malformed HTTP 200 response is not an empty search. Partial pages with invalid records cannot retire older results. The request page size is capped by the rolling result budget, including when a lower budget is applied. A token explicitly removed through the portal remains removed after restart. Do not run a paid test to validate these paths: the local mocked poller tests cover malformed payloads, restarts and rate limits.
