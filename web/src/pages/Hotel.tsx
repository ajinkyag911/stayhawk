import { useEffect, useMemo } from "react";
import type { HotelGroup, WatchData } from "../lib/types";
import { changeFeed } from "../lib/data";
import { directionsUrl, mapUrl, nearbyUrl, photosUrl } from "../lib/maps";
import { cameBack } from "../lib/history";
import { useStringPref } from "../lib/hooks";
import { Feed } from "../components/Feed";
import { ScanCard } from "../components/ScanCard";
import { StayCard, type Range } from "../components/StayCard";
import { IconFood, IconMap, IconPhoto, IconRoute } from "../components/Icons";
import { Out } from "../components/MapLinks";
import { Empty, SectionHead, Segmented } from "../components/ui";

const RANGES: { value: Range; label: string }[] = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "all", label: "All" },
];

export function HotelPage({ data, group, item, date }: { data: WatchData; group: HotelGroup | undefined; item?: string; date?: string }) {
  const [saved, setRange] = useStringPref("sh.range", "all");
  const range = RANGES.find((r) => r.value === saved)?.value ?? "all";
  const feed = useMemo(() => (group ? changeFeed(data, group.key) : []), [data, group]);
  // A link to one stay or scan scrolls to it; a link to one date is handled by the scan itself.
  useEffect(() => {
    if (!item || date || cameBack()) return;
    const frame = requestAnimationFrame(() => (document.getElementById(`stay-${item}`) ?? document.getElementById(`scan-${item}`))?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [item, date]);
  if (!group) {
    return (
      <div className="page">
        <Empty title="This hotel is not on the watchlist">
          <a href="#/watchlist">See the watchlist</a>
        </Empty>
      </div>
    );
  }
  return (
    <div className="page">
      <nav className="crumbs" aria-label="You are here">
        <a href="#/watchlist">Watchlist</a>
      </nav>
      <header>
        <h1>{group.name}</h1>
        <div className="map-buttons">
          <Out className="btn" href={mapUrl(group.name)}>
            <IconMap size={18} /> Google Maps
          </Out>
          <Out className="btn" href={photosUrl(group.name)}>
            <IconPhoto size={18} /> Photos
          </Out>
          <Out className="btn" href={directionsUrl("nearest airport", group.name)}>
            <IconRoute size={18} /> From the airport
          </Out>
          <Out className="btn" href={nearbyUrl("restaurants", group.name)}>
            <IconFood size={18} /> Food nearby
          </Out>
        </div>
      </header>

      <div className="toolbar">
        <Segmented label="Show history for" value={range} onChange={setRange} options={RANGES} />
      </div>

      {group.targets.length > 0 && (
        <section aria-labelledby="stays">
          <SectionHead id="stays" title="Exact stays" sub="Checked several times a day." />
          {group.targets.map((t) => (
            <StayCard key={t.id} t={t} range={range} />
          ))}
        </section>
      )}
      {group.scans.length > 0 && (
        <section aria-labelledby="scans">
          <SectionHead id="scans" title="Cheapest dates" sub="Every check-in date in the period, checked once a day." />
          {group.scans.map((s) => (
            <ScanCard key={s.id} scan={s} range={range} focusDate={item === s.id ? date : undefined} />
          ))}
        </section>
      )}
      {feed.length > 0 && (
        <section aria-labelledby="recent">
          <SectionHead id="recent" title="Recent changes" />
          <Feed groups={feed} limit={3} />
        </section>
      )}
    </div>
  );
}
