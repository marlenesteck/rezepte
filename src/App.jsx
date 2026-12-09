// Zutatensuche Ungekocht – App-Logik als JSX (lesbare Fassung von ../app.js).
// ACHTUNG: Diese Datei läuft nicht direkt im Browser und wird von index.html nicht
// geladen. Nach Änderungen hier mit einem JSX-Compiler (klassisches Runtime-Ziel,
// React.createElement) nach ../app.js übersetzen, z. B.:
//   npx esbuild src/App.jsx --jsx=transform --format=esm --outfile=app.js
// Die Komponenten Page, Input, Select, Section, Button, BackToTop, die Hooks
// useState/useMemo und das Theme (useGrokTheme) stellt die Grok-Canvas-Runtime
// (vendor/canvas-runtime.js) als globale Variablen bereit.
//
// Die Rezeptdaten, Themen und Zutaten-Chips liegen in data/recipes.json und
// werden beim Start geladen.

const DATA_URL = new URL("./data/recipes.json", import.meta.url);
async function loadData() {
  const response = await fetch(DATA_URL, {
    cache: "no-cache",
  });
  if (!response.ok) {
    throw new Error(`data/recipes.json konnte nicht geladen werden (HTTP ${response.status})`);
  }
  return response.json();
}
const DATA = await loadData();
const THEMES = DATA.themes;
const CAT_LABELS = DATA.ingredientCategories;
const CATEGORY_ORDER = new Map(CAT_LABELS.map((category, index) => [category.id, index]));
const CHIPS = [...DATA.ingredientChips].sort((a, b) => {
  const categoryDifference =
    (CATEGORY_ORDER.get(a.cat) ?? Number.MAX_SAFE_INTEGER) -
    (CATEGORY_ORDER.get(b.cat) ?? Number.MAX_SAFE_INTEGER);
  if (categoryDifference !== 0) return categoryDifference;
  return a.label.localeCompare(b.label, "de") || a.id.localeCompare(b.id);
});
const URL_PREFIX = DATA.onedrive.urlPrefix;
const URL_SUFFIX = DATA.onedrive.urlSuffix;

// Gleiche Feldnamen wie im Original (c = Code, t = Titel, th = Thema,
// r = OneDrive-ID, k = Suchbegriffe), damit die Suchlogik unverändert bleibt.
const RECIPES = DATA.recipes.map((r) => ({
  c: r.code,
  t: r.title,
  th: r.theme,
  r: r.onedriveId,
  k: r.keywords ?? "",
  d: r.documentType ?? "recipe",
  f: r.formatStatus ?? "standardized",
}));
const UMLAUT = {
  ä: "ae",
  ö: "oe",
  ü: "ue",
  ß: "ss",
  à: "a",
  á: "a",
  â: "a",
  è: "e",
  é: "e",
  ê: "e",
  ë: "e",
  ì: "i",
  í: "i",
  î: "i",
  ï: "i",
  ò: "o",
  ó: "o",
  ô: "o",
  ù: "u",
  ú: "u",
  û: "u",
  ç: "c",
};
function norm(s) {
  let out = "";
  for (const ch of s.toLowerCase()) {
    out += UMLAUT[ch] ?? ch;
  }
  return out.replace(/[^a-z0-9]+/g, " ").trim();
}
function variants(tok) {
  const alt = tok.replace(/ae/g, "a").replace(/oe/g, "o").replace(/ue/g, "u");
  return alt === tok ? [tok] : [tok, alt];
}
function tokenMatches(token, q) {
  if (token === q || token.startsWith(q)) return true;
  if (q.length >= 6 && token.includes(q)) return true;
  return false;
}
function recTokens(rec) {
  const titleParts = norm(rec.t.replace(/[-/]/g, " ")).split(" ").filter(Boolean);
  const ingParts = rec.k ? rec.k.split(" ") : [];
  const all = [...titleParts, ...ingParts];
  const out = [];
  for (const t of all) {
    for (const v of variants(t)) out.push(v);
  }
  return out;
}
function recipeMatches(rec, queryToks) {
  const pool = recTokens(rec);
  return queryToks.every((q) => variants(q).some((qv) => pool.some((t) => tokenMatches(t, qv))));
}
function matchingKeywords(rec, queryToks) {
  if (queryToks.length === 0 || !rec.k) return [];
  const words = rec.k.split(" ").filter(Boolean);
  return words.filter((w) =>
    queryToks.some((q) => variants(q).some((qv) => variants(w).some((wv) => tokenMatches(wv, qv)))),
  );
}
function pdfUrl(rec) {
  return rec.r ? URL_PREFIX + rec.r + URL_SUFFIX : null;
}
function recordLabel(rec) {
  const labels = [];
  if (rec.d === "collection") labels.push("Sammlung");
  if (rec.d === "reference") labels.push("Referenz");
  if (rec.f === "original") labels.push("Original");
  return labels.join(" · ");
}
function isStockToken(t) {
  return t.endsWith("bouillon") || t.endsWith("fond") || t.endsWith("bruehe");
}
function tokenHitsKey(t, k) {
  if (isStockToken(t)) return false;
  if (t === "rinde" || t.startsWith("rinde")) return false;
  if (k === "rind") return t === "rind" || t.startsWith("rinds");
  if (k === "lachs" && t.startsWith("lachsforelle")) return false;
  return tokenMatches(t, k);
}
function chipMatches(rec, chip) {
  const pool = recTokens(rec);
  if (chip.id === "forelle" && pool.includes("williams")) {
    return pool.some((t) => t.includes("forellen") || t.startsWith("lachsforelle"));
  }
  return chip.keys.some((k) => variants(k).some((qv) => pool.some((t) => tokenHitsKey(t, qv))));
}
function themeMark(theme, th) {
  const pool = [
    ...theme.dataviz.categorical,
    ...theme.dataviz.sequential,
    theme.dataviz.other,
  ].filter(Boolean);
  return pool[(th - 1) % pool.length] ?? theme.dataviz.categorical[0] ?? theme.text.accent;
}
function catColor(theme, cat) {
  const c = theme.dataviz.categorical;
  const chart = theme.chart;
  if (cat === "fleisch") return c[1] ?? chart[1] ?? c[0];
  if (cat === "gemuese") return c[2] ?? chart[2] ?? c[0];
  if (cat === "kraeuter") return c[0] ?? chart[0];
  if (cat === "milch") return theme.fill.accent;
  if (cat === "ernaehrung") return theme.text.accentDeep;
  return chart[3] ?? theme.text.accentDeep;
}
function App() {
  const theme = useGrokTheme();
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState("all");
  const [picked, setPicked] = useState([]);
  const queryToks = useMemo(() => norm(query).split(" ").filter(Boolean), [query]);
  const activeChips = useMemo(() => CHIPS.filter((c) => picked.includes(c.id)), [picked]);
  const highlightToks = useMemo(() => {
    const keys = activeChips.flatMap((c) => c.keys);
    return [...queryToks, ...keys];
  }, [queryToks, activeChips]);
  const results = useMemo(() => {
    return RECIPES.filter((rec) => {
      if (topic !== "all" && rec.th !== Number(topic)) return false;
      if (queryToks.length > 0 && !recipeMatches(rec, queryToks)) return false;
      if (activeChips.length > 0 && !activeChips.every((c) => chipMatches(rec, c))) {
        return false;
      }
      return true;
    });
  }, [topic, queryToks, activeChips]);
  const themeOptions = [
    {
      value: "all",
      label: "Alle Themen",
    },
    ...Object.keys(THEMES).map((k) => ({
      value: k,
      label: `${k.padStart(2, "0")} ${THEMES[Number(k)]}`,
    })),
  ];
  const hasFilter = queryToks.length > 0 || topic !== "all" || picked.length > 0;
  const toggleChip = (id) => {
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const resetFilters = () => {
    setQuery("");
    setTopic("all");
    setPicked([]);
  };
  return (
    <Page
      title="Zutatensuche Ungekocht"
      summary="Rezepte, Sammlungen und Referenz-PDFs durchsuchen. Mehrere Wörter und ausgewählte Zutaten müssen alle vorkommen. Verknüpfte PDFs öffnen in OneDrive; fehlende PDF-Links sind markiert."
      width="wide"
    >
      <div
        style={{
          position: "sticky",
          top: 0,
          zIndex: 2,
          background: theme.bg.base,
          paddingTop: 4,
          paddingBottom: 12,
          borderBottom: `1px solid ${theme.border.subtle}`,
        }}
      >
        <Input
          label="Zutaten"
          value={query}
          onChange={setQuery}
          placeholder="z. B. Lauch Kartoffel"
        />
        <Select label="Thema" value={topic} onChange={setTopic} options={themeOptions} />
      </div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 24,
          alignItems: "flex-start",
        }}
      >
        <div
          style={{
            flex: "1 1 260px",
            maxWidth: 440,
          }}
        >
          <Section heading="Häufige Zutaten" collapsible={true} defaultOpen={true}>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 10,
                marginBottom: 12,
                alignItems: "center",
              }}
            >
              {CAT_LABELS.map((cat) => {
                const color = catColor(theme, cat.id);
                return (
                  <div
                    key={cat.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      fontFamily: theme.font.family,
                      fontSize: theme.font.caption.fontSize,
                      lineHeight: theme.font.caption.lineHeight,
                      letterSpacing: theme.font.caption.letterSpacing,
                      fontVariationSettings: theme.font.caption.fontVariationSettings,
                      color: theme.text.secondary,
                    }}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: theme.radius.full,
                        background: color,
                        flexShrink: 0,
                      }}
                    />
                    {cat.label}
                  </div>
                );
              })}
            </div>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 8,
                marginBottom: hasFilter ? 12 : 0,
              }}
            >
              {CHIPS.map((chip) => {
                const on = picked.includes(chip.id);
                const color = catColor(theme, chip.cat);
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => toggleChip(chip.id)}
                    style={{
                      fontFamily: theme.font.family,
                      fontSize: theme.font.label.fontSize,
                      lineHeight: theme.font.label.lineHeight,
                      letterSpacing: theme.font.label.letterSpacing,
                      fontVariationSettings: theme.font.label.fontVariationSettings,
                      fontWeight: on ? theme.weight.semibold : theme.weight.medium,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      minHeight: 40,
                      padding: "8px 14px",
                      borderRadius: theme.radius.full,
                      border: `2px solid ${on ? theme.fill.primary : color}`,
                      background: on ? theme.fill.primary : `${color}${theme.dataviz.areaAlpha}`,
                      color: on ? theme.text.onPrimary : theme.text.primary,
                      cursor: "pointer",
                    }}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: theme.radius.full,
                        background: color,
                        flexShrink: 0,
                        boxShadow: on ? `0 0 0 1px ${theme.text.onPrimary}` : void 0,
                      }}
                    />
                    {on ? `✓ ${chip.label}` : chip.label}
                  </button>
                );
              })}
            </div>
            {hasFilter ? <Button label="Zurücksetzen" onClick={resetFilters} /> : null}
          </Section>
        </div>
        <div
          style={{
            flex: "2 1 420px",
            minWidth: 280,
          }}
        >
          {results.length > 0 ? (
            <Section heading="Ergebnisse">
              <Text>{`${results.length} Treffer`}</Text>
              <div>
                {results.map((rec) => {
                  const url = pdfUrl(rec);
                  const hits = matchingKeywords(rec, highlightToks);
                  const mark = themeMark(theme, rec.th);
                  const Result = url ? "a" : "div";
                  const label = recordLabel(rec);
                  return (
                    <Result
                      key={rec.c}
                      href={url || undefined}
                      target={url ? "_blank" : undefined}
                      rel={url ? "noopener noreferrer" : undefined}
                      style={{
                        display: "block",
                        textDecoration: "none",
                        color: "inherit",
                        borderBottom: `1px solid ${theme.border.subtle}`,
                        paddingTop: 8,
                        paddingBottom: 8,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          alignItems: "baseline",
                          gap: 8,
                        }}
                      >
                        <span
                          style={{
                            fontFamily: theme.font.family,
                            fontSize: theme.font.label.fontSize,
                            lineHeight: theme.font.label.lineHeight,
                            letterSpacing: theme.font.label.letterSpacing,
                            fontVariationSettings: theme.font.label.fontVariationSettings,
                            color: theme.text.secondary,
                            flexShrink: 0,
                          }}
                        >
                          {rec.c}
                        </span>
                        <span
                          style={{
                            fontFamily: theme.font.family,
                            fontSize: theme.font.body2.fontSize,
                            lineHeight: theme.font.body2.lineHeight,
                            letterSpacing: theme.font.body2.letterSpacing,
                            fontVariationSettings: theme.font.body2.fontVariationSettings,
                            color: theme.text.primary,
                            flex: "1 1 160px",
                          }}
                        >
                          {rec.t}
                        </span>
                        {label ? (
                          <span
                            style={{
                              fontFamily: theme.font.family,
                              fontSize: theme.font.caption.fontSize,
                              color: theme.text.tertiary,
                              flexShrink: 0,
                            }}
                          >
                            {label}
                          </span>
                        ) : null}
                        <span
                          title={THEMES[rec.th]}
                          style={{
                            width: 8,
                            height: 8,
                            borderRadius: theme.radius.full,
                            background: mark,
                            flexShrink: 0,
                            alignSelf: "center",
                          }}
                        />
                      </div>
                      {hits.length > 0 ? (
                        <div
                          style={{
                            fontFamily: theme.font.family,
                            fontSize: theme.font.caption.fontSize,
                            lineHeight: theme.font.caption.lineHeight,
                            letterSpacing: theme.font.caption.letterSpacing,
                            fontVariationSettings: theme.font.caption.fontVariationSettings,
                            color: theme.text.tertiary,
                            marginTop: 2,
                          }}
                        >
                          {hits.slice(0, 6).join(" · ")}
                        </div>
                      ) : null}
                      {!url ? (
                        <div
                          style={{
                            fontFamily: theme.font.family,
                            fontSize: theme.font.caption.fontSize,
                            color: theme.text.tertiary,
                            marginTop: 2,
                          }}
                        >
                          PDF-Link noch nicht hinterlegt
                        </div>
                      ) : null}
                    </Result>
                  );
                })}
              </div>
            </Section>
          ) : null}
        </div>
      </div>
      <BackToTop label="Nach oben" />
    </Page>
  );
}
export { App as default };
