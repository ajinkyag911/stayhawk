import { useMemo } from "react";
import type { WatchData } from "../lib/types";
import { changeFeed, groupHotels } from "../lib/data";
import { ago, plural } from "../lib/format";
import { useKept } from "../lib/history";
import { Feed } from "../components/Feed";
import { Empty, SectionHead, Select } from "../components/ui";
import { WatchedHotel } from "../components/WatchedHotel";

export function WatchlistPage({ data }: { data: WatchData }) {
  const groups = useMemo(() => groupHotels(data), [data]);
  const feed = useMemo(() => changeFeed(data), [data]);
  return (
    <div className="page">
      <header>
        <h1>Watchlist</h1>
        <p className="lede">Hotels followed closely: exact stays several times a day, and every check-in date in a season once a day. Last checked {ago(data.generated_at)}.</p>
      </header>
      {groups.length === 0 ? (
        <Empty title="Nothing on the watchlist">Open any hotel and choose “Add this hotel to the watchlist”.</Empty>
      ) : (
        <ul className="watch-list">
          {groups.map((g) => (
            <WatchedHotel key={g.key} g={g} />
          ))}
        </ul>
      )}
      <section aria-labelledby="changes">
        <SectionHead id="changes" title="Latest changes" action={feed.length > 4 && <a className="more" href="#/activity">All changes</a>} />
        <Feed groups={feed.slice(0, 4)} limit={4} />
      </section>
    </div>
  );
}

export function ActivityPage({ data }: { data: WatchData }) {
  const groups = useMemo(() => groupHotels(data), [data]);
  const [only, setOnly] = useKept("only", "");
  const feed = useMemo(() => changeFeed(data, only || undefined), [data, only]);
  return (
    <div className="page">
      <nav className="crumbs" aria-label="You are here">
        <a href="#/watchlist">Watchlist</a>
      </nav>
      <header>
        <h1>Every price change</h1>
        <p className="lede">Each check is compared with the one before it. Newest first.</p>
      </header>
      <section>
        <div className="section-head">
          <p className="count">{plural(feed.length, "update")}</p>
          <Select label="Hotel" hideLabel value={only} onChange={setOnly}>
            <option value="">All hotels</option>
            {groups.map((g) => (
              <option key={g.key} value={g.key}>
                {g.name}
              </option>
            ))}
          </Select>
        </div>
        <Feed key={only} name={`feed ${only}`} groups={feed} limit={15} step={20} />
      </section>
    </div>
  );
}
