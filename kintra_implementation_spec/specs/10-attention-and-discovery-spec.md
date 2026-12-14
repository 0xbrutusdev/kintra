# 10 — Attention & Discovery Specification

## 1. Purpose

Provide a transparent discovery layer that summarizes public attention and platform activity. It is not a price oracle and must not directly change pool prices, fees or execution.

## 2. Separate dimensions

- Attention: external public interest.
- Momentum: rate of change in attention.
- Community activity: participation inside the platform.
- Market activity: on-chain volume, liquidity and trading.

Do not merge these into one opaque “quality” score.

## 3. Candidate data sources

Use only sources with permitted API access and clear terms:
- X API, subject to access and rate limits.
- YouTube Data API.
- Google Trends or a licensed provider.
- Wikipedia pageviews.
- Sports/event data providers where licensing permits.
- KINTRA on-chain activity.

Do not scrape sites in violation of terms. Record source coverage and data freshness.

## 4. Scoring

Begin with transparent component metrics rather than a single weighted score. If a composite score is later introduced:
- Publish formula and model version.
- Normalize by category and baseline.
- Detect spam/bot activity.
- Cap single-source dominance.
- Expose missing-data penalties or confidence.
- Keep historical score versions.
- Backtest for manipulation and unintended incentives.

Any initial weights are hypotheses and require validation.

## 5. UI

Display:
- Score or component values.
- 1h / 24h / 7d / 30d change where data supports it.
- Source attribution.
- Last updated timestamp.
- Coverage/confidence.
- Explanation tooltip.
- Historical chart.

Avoid language such as “guaranteed trending”, “price predictor” or “buy signal”.
