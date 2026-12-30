import { useEffect, useMemo, useRef, useState } from "react";
import type { Abouts, FinderData, WatchData } from "./lib/types";
import { AboutProvider } from "./lib/about";
import { HAS_WATCHLIST, groupHotels, loadFinder, loadWatch, repoUrl } from "./lib/data";
import { ago } from "./lib/format";
import { settleScroll } from "./lib/history";
import { useRoute, useTheme, type Route, type Theme } from "./lib/hooks";
import { TripProvider } from "./lib/trip";
import { IconBed, IconChart, IconCompass, IconEye, IconMonitor, IconMoon, IconSun, Logo } from "./components/Icons";
import { PlanTitle } from "./components/TripForm";
import { Empty, Loading } from "./components/ui";
import { HotelPage } from "./pages/Hotel";
import { ActivityPage, WatchlistPage } from "./pages/Lists";
import { PlacePage } from "./pages/Place";
import { PlanPage } from "./pages/Plan";
import { StayPage } from "./pages/Stay";
import { StaysPage } from "./pages/Stays";
import { TrendsPage } from "./pages/Trends";

const NAV = [
  { href: "#/", id: "plan", label: "Plan", icon: IconCompass },
  { href: "#/stays", id: "stays", label: "Hotels", icon: IconBed },
  { href: "#/trends", id: "trends", label: "Trends", icon: IconChart },
  { href: "#/watchlist", id: "watchlist", label: "Watchlist", icon: IconEye },
] as const;

const SECTION: Record<Route["page"], string> = {
  plan: "plan", place: "plan", stays: "stays", stay: "stays", trends: "trends", watchlist: "watchlist", hotel: "watchlist", activity: "watchlist", missing: "",
};

const THEMES: { value: Theme; icon: typeof IconSun; label: string }[] = [
  { value: "system", icon: IconMonitor, label: "Match device" },
  { value: "light", icon: IconSun, label: "Light" },
  { value: "dark", icon: IconMoon, label: "Dark" },
];

/** undefined while loading, null when it could not be loaded. */
type Loaded<T> = T | null | undefined;

function titleOf(route: Route, finder: Loaded<FinderData>): string {
  switch (route.page) {
    case "plan": return "Where can your budget take you?";
    case "stays": return route.place ? `Hotels in ${finder?.places.find((p) => p.id === route.place)?.name ?? "this place"}` : "Hotels";
    case "stay": return finder?.hotels.find((h) => h.key === route.key)?.name ?? "Hotel";
    case "place": return finder?.places.find((p) => p.id === route.id)?.name ?? "Place";
    case "trends": return "Price trends";
    case "watchlist": return "Watchlist";
    case "activity": return "Every price change";
    case "hotel": return route.key;
    case "missing": return "Page not found";
  }
}

/** The heading of a page, where it doesn't depend on anything still loading. */
function titleWhileLoading(route: Route) {
  if (route.page === "plan") return <PlanTitle query={route.query} />;
  if (route.page === "stays" && !route.place) return "Hotels";
  if (route.page === "trends") return "Price trends";
}

export function App() {
  const { route: asked, entry } = useRoute();
  const route: Route = !HAS_WATCHLIST && SECTION[asked.page] === "watchlist" ? { page: "missing" } : asked;
  const [theme, setTheme] = useTheme();
  const [watch, setWatch] = useState<Loaded<WatchData>>(undefined);
  const [finder, setFinder] = useState<Loaded<FinderData>>(undefined);
  const [about, setAbout] = useState<Abouts | null>(null); // only when it came with the prices

  useEffect(() => {
    if (HAS_WATCHLIST) loadWatch().then(setWatch, () => setWatch(null));
    loadFinder().then(
      (loaded) => {
        setAbout(loaded.about);
        setFinder(loaded.data);
      },
      () => setFinder(null),
    );
  }, []);

  // On every move to another page: settle the scroll, and move focus so screen readers follow.
  const arrived = useRef(false);
  const first = useRef(entry).current;
  useEffect(() => {
    if (arrived.current) document.getElementById("main")?.focus({ preventScroll: true });
    arrived.current = true;
    return settleScroll();
  }, [entry]);
  useEffect(() => {
    document.title = `${titleOf(route, finder)} · Stayhawk`;
  }, [route, finder]);

  const groups = useMemo(() => (watch ? groupHotels(watch) : []), [watch]);
  const current = THEMES.findIndex((t) => t.value === theme);
  const next = THEMES[(current + 1) % THEMES.length];
  const ThemeIcon = THEMES[Math.max(0, current)].icon;

  const failed = <Empty title="Couldn't load the prices">Check your connection, then reload the page.</Empty>;
  const body = () => {
    switch (route.page) {
      case "missing": return <Empty title="Page not found"><a href="#/">Plan a trip</a></Empty>;
      case "watchlist":
      case "activity":
      case "hotel":
        if (!HAS_WATCHLIST) return null; // never shown: lets the build leave these pages out
        if (watch === undefined) return <Loading />;
        if (watch === null) return failed;
        if (route.page === "watchlist") return <WatchlistPage data={watch} />;
        if (route.page === "activity") return <ActivityPage data={watch} />;
        return <HotelPage key={entry} data={watch} group={groups.find((g) => g.key === route.key)} item={route.item} date={route.date} />;
      default:
        if (finder === undefined) return <Loading title={titleWhileLoading(route)} form={route.page === "plan"} />;
        if (finder === null) return failed;
        if (route.page === "stays") return <StaysPage key={entry} data={finder} place={route.place} query={route.query} />;
        if (route.page === "stay") return <StayPage key={entry} data={finder} hotelKey={route.key} when={route.when} />;
        if (route.page === "place") return <PlacePage key={entry} data={finder} id={route.id} />;
        if (route.page === "trends") return <TrendsPage data={finder} />;
        return <PlanPage key={entry} data={finder} query={route.query} />;
    }
  };
  const nav = (withIcons: boolean) =>
    NAV.filter((n) => HAS_WATCHLIST || n.id !== "watchlist").map((n) => (
      <a key={n.id} href={n.href} aria-current={SECTION[route.page] === n.id ? "page" : undefined}>
        {withIcons && <n.icon size={22} />}
        {n.label}
      </a>
    ));

  return (
    <TripProvider data={finder ?? null}>
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}>
        Skip to content
      </a>
      <header className="top">
        <div className="top-in">
          <a className="brand" href="#/">
            <Logo /> Stayhawk
          </a>
          <nav className="nav" aria-label="Main">{nav(false)}</nav>
          <div className="top-slot" id="top-slot" />
          <button type="button" className="icon-btn" onClick={() => setTheme(next.value)} aria-label={`Colours: ${THEMES[Math.max(0, current)].label}. Switch to ${next.label}.`} title={`Colours: ${THEMES[Math.max(0, current)].label}`}>
            <ThemeIcon key={theme} size={20} />
          </button>
        </div>
      </header>
      <main id="main" tabIndex={-1} className={entry === first ? "first" : undefined}>
        <AboutProvider wait={!finder} inline={about} page={entry}>{body()}</AboutProvider>
      </main>
      <footer className="foot">
        <div className="foot-in">
          <p>
            Prices are in rupees, for two people sharing a room, and usually before taxes. {finder && <>Last updated {ago(finder.generated_at)}. </>}
            Stayhawk takes no commission and sells nothing.
          </p>
          <p>
            <a href={repoUrl()} target="_blank" rel="noopener noreferrer">Source code</a> Exchange rates: European Central Bank and{" "}
            <a href="https://www.exchangerate-api.com" target="_blank" rel="noopener noreferrer">Exchange Rate API</a>
          </p>
        </div>
      </footer>
      <nav className="tabs" aria-label="Main">{nav(true)}</nav>
    </TripProvider>
  );
}
