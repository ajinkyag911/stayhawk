import { priceText, type FeedGroup } from "../lib/data";
import { ago, fmtDateTime, plural } from "../lib/format";
import { useKept } from "../lib/history";
import { Reorder } from "./Motion";
import { Delta, Tag } from "./ui";

const PREVIEW = 3;

function Group({ g }: { g: FeedGroup }) {
  const [open, setOpen] = useKept(`group ${g.href} ${g.t}`, false);
  const count = (kind: string) => g.items.filter((i) => i.kind === kind).length;
  const parts = [
    count("down") && `${count("down")} cheaper`,
    count("up") && `${count("up")} dearer`,
    count("back") && `${count("back")} back on sale`,
    count("soldout") && `${count("soldout")} sold out`,
  ].filter(Boolean);
  const text = (v: number | null | undefined) => priceText(v, g.rate, g.currency);
  return (
    <li className="feed-group" data-move={`${g.href} ${g.t}`}>
      <div className="feed-head">
        <a href={g.href}>{g.hotel}</a>
        <span className="muted small">{g.sub}</span>
        <time className="muted small" dateTime={g.t} title={fmtDateTime.format(new Date(g.t))}>
          {ago(g.t)}
        </time>
      </div>
      {g.items.length > PREVIEW && (
        <p className="small muted">
          {plural(g.items.length, "date")} changed: {parts.join(", ")}
        </p>
      )}
      <ul className="feed-items">
        {(open ? g.items : g.items.slice(0, PREVIEW)).map((it, i) => (
          <li key={i} className={i >= PREVIEW ? "appear" : undefined}>
            <a href={it.href}>{it.label}</a>
            <span className="feed-prices">
              {it.newLow && <Tag tone="save">Lowest yet</Tag>}
              {it.kind === "soldout" ? (
                <span className="muted">Sold out, was {text(it.from)}</span>
              ) : it.kind === "back" ? (
                <>
                  <span className="muted small">back on sale</span> <strong>{text(it.to)}</strong>
                </>
              ) : (
                <>
                  <Delta pct={it.pct} /> <s className="muted">{text(it.from)}</s> <strong>{text(it.to)}</strong>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
      {g.items.length > PREVIEW && (
        <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show fewer" : `Show all ${g.items.length}`}
        </button>
      )}
    </li>
  );
}

export function Feed({ groups, limit = 6, step = 10, name = "feed" }: { groups: FeedGroup[]; limit?: number; step?: number; name?: string }) {
  const [shown, setShown] = useKept(name, limit);
  if (!groups.length) return <p className="muted">No price changes yet.</p>;
  return (
    <Reorder order={`${name} ${shown}`}>
      <ol className="feed">
        {groups.slice(0, shown).map((g) => (
          <Group key={`${g.href}|${g.t}`} g={g} />
        ))}
      </ol>
      {shown < groups.length && (
        <button type="button" className="btn wide" onClick={() => setShown(shown + step)}>
          Show older changes
        </button>
      )}
    </Reorder>
  );
}
