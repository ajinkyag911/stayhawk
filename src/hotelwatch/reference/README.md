# Reference data

Facts the app can't measure itself. Check them when the "checked" date is a few months old.

- `events.json`: holidays and events that move hotel prices. Public holidays come from the
  `holidays` Python package (29 Dec 2026); Tet follows Vietnam's announced seven-day break,
  Malaysian school holidays a published 2027 calendar. Singapore's and Indonesia's dates come from
  their published 2027 lists, the Grand Prix from Formula 1's calendar, the tulip season from
  Keukenhof's opening dates, and those for Kerala, Austria, the Netherlands, Norway and Sweden from
  published 2027 calendars. Eid depends on the moon and cherry blossom on
  the weather, so those dates are approximate. Extend it every year.
- `trip-costs.json`: flights, visas, daily spending and weather for the trip planner. Each figure
  names its source in the file.
