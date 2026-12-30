# Stayhawk

Plan a holiday on a budget, from India. Give it a total for everyone and it works out where that
can take you: flights, a well-rated hotel, the visa, food and getting around, in 29 places across
Asia and Europe. Behind it is a growing archive of prices for thousands of hotels, added to
daily, that shows which dates are cheap, what a hotel normally charges and whether today's price is really low. It also
watches specific rooms and alerts when they get cheaper. Runs on GitHub Actions; the app is served
by GitHub Pages. No server, no cost.

Live: https://ajinkyag911.github.io/stayhawk/

## How it works

```
watchlist.json ─┬─► hotelwatch run   (every 6 h) ──► data/history.jsonl   spot readings
                │                                      data/alerts.json    only when something fired
                └─► hotelwatch scan  (daily)     ──► data/scans.jsonl     one price per check-in date
                                                  └─► docs/data/history.json   what the page reads
```

* **Targets** are one room for one stay. Each run records the headline total the booking page
  shows for that stay, plus every rate plan behind it.
* **Scans** are one room for a fixed stay length across a window of check-in dates. Each run
  prices every date in the window. The page shows a price board (one row per check-in date:
  price now, last change, range seen, and a step chart of its history, expandable to the full
  change log), a calendar heatmap of today's prices, and how the cheapest option has moved.
* **What changed.** The Activity page is a feed of price changes, newest first: each scan's
  changes grouped into one entry, plus changes to watched stays. Every date links to its row.
* **Providers** know one booking engine each and are selected by the `provider` field:
  * `swiftbook` — STAAH SwiftBook (`swiftbook.io/inst/#home?propertyId=…`). Prices before tax.
  * `propertyibe` — the "propertyibe2" JavaServer Faces engine (e.g. `booking.example.com/propertyibe2/`).
    Prices include taxes and fees.
  * `xotelo` — the free [Xotelo](https://xotelo.com) API over TripAdvisor's rate comparison; the
    `url` is the hotel's TripAdvisor page. Gives the **cheapest room** on each travel site
    (Booking.com, Agoda, Trip.com…) as a stay total; `rate_plan` can pin one site. A fallback for
    hotels whose own engine can't be read. Taxes may be extra, depending on the site.

  Each reading carries `price_basis` (`before_tax` or `after_tax`) and the page labels it.
  Add an engine by implementing `fetch(target) -> Reading` in `src/hotelwatch/providers/` and
  registering it in `providers/__init__.py`.
* **Currency.** Everything is shown in INR. Engines that quote in another currency are converted
  at that day's rate, fetched once per run (ECB rates from api.frankfurter.dev, falling back to
  open.er-api.com for currencies the ECB lacks) and stored with the reading as `fx_rate`. Price changes and alerts are
  judged on the native figure, and the page converts all history at the latest rate, so a
  currency move never looks like the hotel changing its price. `alert_below` is always in INR.
* **Alerts** fire when a spot price crosses below `alert_below`, hits a new all-time low, or
  drops 5% or more since the previous reading (unless it is only falling back from a brief spike). The workflow opens or comments on a GitHub issue
  labelled `price-alert` (GitHub emails you) and pushes to an [ntfy](https://ntfy.sh) topic if
  the `NTFY_TOPIC` repository secret is set.

Sites behind bot challenges (Booking.com, for one) are deliberately not supported; this tool
only talks to engines that answer a plain HTTP client.

## Hotel prices in 29 places

`finder.json` names the places, the stay (4 nights, 2 adults), the bar a hotel must clear
(TripAdvisor 4.0+ from 200+ reviews, no hostels or campsites) and how many requests a day may use.
One run a day covers all places:

```
finder.json ─► hotelwatch find fetch --out obs
             ─► hotelwatch find merge obs/*.json ─► data/finder/observations/   every price, kept
                                                 ─► data/finder/catalog-*.json  the hotels followed
                                                 ─► data/finder/hints-*.json    cheap/dear night labels
                                                 ─► data/finder/shown.json      the best stays, to recheck
                                                 ─► docs/data/finder.json       places and hotels in brief
                                                 ─► docs/data/details.json      pictures, links, map positions
                                                 ─► docs/data/places/*.json     one place in full
             ─► hotelwatch find check            is the search wide and accurate enough?
```

Prices come from Xotelo's free API over TripAdvisor's rate comparison: the **cheapest room** on
each travel site, as a stay total in INR; taxes may be extra.

**Which hotels.** The ones people stay in: the most-reviewed hotels of a place until they hold 80%
of all its reviews, less those under the bar. That is about 60 hotels in Munnar and 450 in Paris,
some 3,700 in all. The lists are read again every four weeks, which also brings in up to ten hotels
a place whose reviews are growing fast (`catalog.py`).

**Which dates.** Requests are the scarce resource: 2,000 a day, so each goes where it teaches most
(`sampling.py`). Twelve hotels a place, the comparison group, are priced for the same stays every
fortnight, which is what trends are made of. The best stays on the page are checked again daily, and
100 random ones test our estimates. All the rest, about 1,000 a day, goes round all hotels, a
different date each time: first those never checked, then those that look like a deal or have few
prices, then the oldest check. A run that is slow, or finds the API down, stops early and keeps what
it has.

**Is it good enough?** `hotelwatch find check` scores the search against four marks: 95% of hotels
asked at least once, 90% of affordable ones asked five times, a typical error of 15% or less, and
under 20% empty replies.

**Which price counts.** The single lowest listing is often out of date or members-only, so the page
uses the *firm* price: the lowest that a second site comes within 5% of. If no two sites agree it is
the second lowest, marked unconfirmed. Expedia.com and Hotels.com belong to one company and mostly
show the same price, so wherever sites are counted they count as one.

**Which prices are left out.** For dates a hotel isn't really selling it may list a dummy price that
every site copies, so sites agree on it (`placeholders.py`). A site's price is set aside when it is
over 6.5 times what the hotel normally charges, allowing for the season; or when the same total, at
twice the normal price or more, turns up on that site for check-ins two months apart or more, along
with that site's prices close to it in between. The normal rules then apply to what remains. If
nothing does, the page says "No reliable price for these dates" and the stay counts nowhere. A hotel
with fewer than five priced dates is held against the lowest price any site has listed for it, on the
first sign only. The archive keeps every price.

**What is normal.** `pricing.py` splits prices into a hotel level and a date index for each place.
That gives the price a hotel normally charges on a date, and a range that holds about eight prices
in ten. It uses the last 60 days of checks and starts from a hotel's first price: replayed on real
prices, such an estimate was typically 17% off with one price and 14% with five, and the range is
wider for a hotel with few. A price is called a deal only when it is under that range and 25% or
more below the usual price, with at least eight dates behind that. When it is over 20% below the
middle site in the same check, only a cheap few have it, often because it is for members or another
room. It is still shown, with a note such as "Only 3 of 9 sites have this price", but never called
or listed as a deal. Nor is any price on dates where fewer than five hotels were priced within a
day: what is usual then is a rough guess, and the page says so.

**Three separate questions.** For each hotel's best date the page answers: is the price low for
these dates, is the hotel good value next to similar ones, and how sure are we? Low confidence caps
the score (0 to 100: 60 for the deal, 25 for value, 15 for rating); it never adds to it.

**Trends** (`trends.py`) compare the same stay at two times on the sites listed both times: the
price level by date and month, the effect of holidays, week-to-week change, what prices did by how
far ahead the stay was, and the biggest real drops. The price history on a hotel's page does the
same: it gives the change since the check before, not totals, because a site appearing for the first
time lowers the best price without anyone cutting it.

**Book now or wait?** There is no advice yet. The rule being tried (`waiting.py`) is scored in public
on the Trends page, and advice appears only after ten separate three-week windows, 100 hotels and a
clear win. The earliest that can happen is June 2027. Each window is scored once, three days after
it ends, and kept in `data/finder/waiting.json`.

**The archive.** `data/finder/observations/<place>/<month>/<run>.jsonl.gz` holds every price from
every travel site at every check, including past dates and hotels no longer followed. Files are never
rewritten. It starts on 14 Nov 2026, and everything the page shows is worked out from it afresh on
every run. `src/hotelwatch/observations.py` documents the fields; DuckDB reads it directly:

```sql
select location, check_in, median(price) from read_json_auto('data/finder/observations/*/*/*.jsonl.gz')
where why = 'sweep' group by all order by all;
```

**Add a place.** Add it to `locations` in `finder.json` with its TripAdvisor `location_key` (or a
list of them), and a two-letter `country_code` if the country isn't in `COUNTRY_CODES`. The next daily
run picks it up. For the planner, add its airport, daily costs and weather to
`src/hotelwatch/reference/trip-costs.json`, and its holidays to `events.json`.

## Trip planner

Hotel prices are real checks where we have them, and otherwise the hotel's usual price for that
month; the page says which. Any of the next twelve months can be chosen. Where hardly any hotel in a
place has a price for that month yet, the page says it is guessing from what they usually charge; it
never picks such a month itself. We only price 4-night stays, so on a longer trip the further nights are
counted at the hotel's usual price on those dates, less any long-stay discount we have measured.
The rest are estimates, and visitors can type in their own fare and daily spending:

* **Flights** are our own estimate from distance, not live fares: ₹5,500 plus ₹8.50 for each
  kilometre between the two cities, for a return ticket, adjusted for busy months. Eight
  places cost more or less to reach than their distance suggests (Bali 13% less, Oslo 10% more), so
  theirs are scaled. Against about 150 typical fares the median error was 9%, and one in ten was more than 22% out; a single month's fare
  can be further off. The page links to live fares.
* **Hotel taxes** add 16.5%, because most sites quote before tax.
* **Visas** are for Indian passports, with a link to the official page for each country.
* **Food and getting around** is a rounded daily figure per person, careful or comfortable.
* **Weather** is a ten-year average for the month.

Places are ordered by weather, how cheap hotels are against their own typical price, room left in
the budget and hotel rating. `src/hotelwatch/reference/` holds the figures and their sources; check
them every few months.

## Add a hotel

Append to `targets` (a specific stay) or `scans` (a date window) in `watchlist.json`, in the private
repo, and push.

```json
{
  "id": "unique-slug",
  "name": "Hotel · Room name",
  "url": "<booking engine URL>",
  "provider": "swiftbook",
  "room": "Room name as shown on the booking page",
  "rate_plan": "Breakfast and Dinner",
  "check_in": "2027-01-29",
  "check_out": "2027-02-02",
  "adults": 2,
  "children": [],
  "alert_below": 36000,
  "country": "IN"
}
```

A scan replaces `check_in`/`check_out`/`alert_below` with `nights`, `from` and `to` (check-in
dates, inclusive, at most a year). `rate_plan` is an optional substring filter; omit it to track
the cheapest plan. `country` is the guest country some engines price by. Run
`hotelwatch validate` before pushing. `watchlist.example.json` is a working example.

## Where things live

This repo holds the code and nothing else. Collected prices and the watchlist are in a private repo,
whose scheduled jobs install this code, collect prices and publish the finished page data.

```
private repo   daily: collect prices ─► build finder.json and places/ ─┐
this repo      on a push to web/: build the app ───────────────────────┴─► gh-pages ─► the site
```

`gh-pages` is always a single commit (`scripts/publish.sh`), so earlier prices don't pile up in its
history. The app and its data are published separately, so a new version of the app must still read
the previous day's data.

## Web app

The front end lives in `web/` (React + TypeScript + Vite, no runtime dependencies beyond React) and
builds into `docs/`, which git ignores.

```sh
curl -sL https://github.com/ajinkyag911/stayhawk/archive/gh-pages.tar.gz | tar xz
mkdir -p docs && mv stayhawk-gh-pages/data docs/data && rm -r stayhawk-gh-pages   # today's data
cd web
npm ci
npm run dev      # http://localhost:5173, reads docs/data/*.json
npm test         # planner, links and wording
npm run build    # type-checks, then writes docs/index.html and docs/assets/
```

Pages: **Plan** (the budget planner), **Hotels** (every hotel followed, with filters), a page per
hotel (price calendar, usual range, price by site, trip cost, map, photos and directions), a page
per place (cheap months, weather, visa) and **Trends**. With `VITE_WATCHLIST=1` and a
`docs/data/history.json` there is also a **Watchlist**, for private use. The trip is kept in the address, so a plan can be shared as a link. Light
and dark themes; works on phones.

Map buttons use Google's documented Maps links. Maps has no documented link straight to a place's
photos, so "Photos" opens a Google Images search.

## Local development

```sh
uv venv --python 3.12 .venv && uv pip install -e ".[dev]" --python .venv/bin/python
.venv/bin/pytest
.venv/bin/ruff check . && .venv/bin/ruff format --check .
.venv/bin/hotelwatch run --dry-run          # fetch spot prices and print, write nothing
.venv/bin/hotelwatch scan --only <scan-id>  # price one window and record it
.venv/bin/hotelwatch build                   # rebuild everything in docs/data/ from data/
.venv/bin/hotelwatch find fetch --only munnar --out obs  # about 70 requests
.venv/bin/hotelwatch find merge obs/munnar.json  # file into data/finder/ and rebuild the page data
.venv/bin/hotelwatch find check                  # score the search
python3 -m http.server -d docs 8765         # view the page at http://localhost:8765
```

## Notes

* `X-Api-Key` for SwiftBook is a public key embedded in the booking page's JavaScript.
  Override with the `SWIFTBOOK_API_KEY` environment variable if it rotates.
* The propertyibe provider keeps one server session per property and waits 0.6 s between
  requests, so a 90-day scan takes a couple of minutes.
* **Bot checks.** When a site answers with a bot check (a Cloudflare challenge, `cf-mitigated:
  challenge`), the provider still retries as usual but never tries to solve or get around it.
  A spot target that stays blocked is logged as a warning and retried next run; it doesn't fail
  the job. A scan stops after 3 blocked dates in a row, and a scan blocked outright isn't stored,
  so the page keeps the previous prices. Results are saved scan by scan, so a run that hits the
  time limit keeps what it finished.
