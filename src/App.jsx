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
const RATING_SESSION_KEY = "rezepte.supabase.session.v1";

function supabaseConfig() {
  const config = window.__RECIPE_SUPABASE_CONFIG ?? {};
  const url = typeof config.url === "string" ? config.url.trim().replace(/\/+$/, "") : "";
  const anonKey = typeof config.anonKey === "string" ? config.anonKey.trim() : "";
  if (!url || !anonKey) {
    throw new Error("Supabase ist noch nicht konfiguriert. Bitte Projekt-URL und öffentlichen Client-Key in index.html eintragen.");
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error("Die Supabase-Projekt-URL ist ungültig.");
  }
  const localhost = ["localhost", "127.0.0.1", "[::1]"].includes(parsedUrl.hostname);
  if (parsedUrl.protocol !== "https:" && !(parsedUrl.protocol === "http:" && localhost)) {
    throw new Error("Die Supabase-Projekt-URL muss HTTPS verwenden.");
  }
  return { url, anonKey };
}

async function supabaseRequest(config, endpoint, { method = "GET", body, accessToken, headers = {} } = {}) {
  const response = await fetch(`${config.url}${endpoint}`, {
    method,
    headers: {
      apikey: config.anonKey,
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }
  if (!response.ok) {
    throw new Error(data?.msg ?? data?.message ?? data?.error_description ?? `Supabase-Anfrage fehlgeschlagen (HTTP ${response.status}).`);
  }
  return data;
}

function sessionFromResponse(data) {
  if (!data?.access_token || !data?.refresh_token || !data?.user?.id) {
    throw new Error("Supabase hat keine vollständige Sitzung zurückgegeben.");
  }
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at ?? Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
    user: data.user,
  };
}

function readStoredSession() {
  const value = window.localStorage.getItem(RATING_SESSION_KEY);
  if (!value) return null;
  const session = JSON.parse(value);
  if (
    !session?.access_token ||
    !session?.refresh_token ||
    !session?.user?.id ||
    !Number.isFinite(session?.expires_at)
  ) {
    throw new Error("Die gespeicherte Anmeldung ist ungültig. Bitte abmelden und erneut anmelden.");
  }
  return session;
}

function persistSession(session) {
  window.localStorage.setItem(RATING_SESSION_KEY, JSON.stringify(session));
}

async function refreshStoredSession(config, session) {
  const response = await supabaseRequest(config, "/auth/v1/token?grant_type=refresh_token", {
    method: "POST",
    body: { refresh_token: session.refresh_token },
  });
  const refreshed = sessionFromResponse(response);
  persistSession(refreshed);
  return refreshed;
}

async function loadRatings(config, session) {
  const endpoint = `/rest/v1/recipe_ratings?select=recipe_code,rating&user_id=eq.${encodeURIComponent(session.user.id)}`;
  const rows = await supabaseRequest(config, endpoint, { accessToken: session.access_token });
  if (!Array.isArray(rows)) throw new Error("Supabase hat eine ungültige Rating-Liste zurückgegeben.");
  return Object.fromEntries(rows.map((row) => [row.recipe_code, row.rating]));
}

async function storeRating(config, session, recipeCode, rating) {
  const filter = `user_id=eq.${encodeURIComponent(session.user.id)}&recipe_code=eq.${encodeURIComponent(recipeCode)}`;
  if (rating === null) {
    await supabaseRequest(config, `/rest/v1/recipe_ratings?${filter}`, {
      method: "DELETE",
      accessToken: session.access_token,
    });
    return;
  }
  await supabaseRequest(config, "/rest/v1/recipe_ratings?on_conflict=user_id,recipe_code", {
    method: "POST",
    body: { user_id: session.user.id, recipe_code: recipeCode, rating },
    accessToken: session.access_token,
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
  });
}

// Gleiche Feldnamen wie im Original (c = Code, t = Titel, th = Thema,
// r = OneDrive-ID, k = Suchbegriffe), damit die Suchlogik unverändert bleibt.
const RECIPES = DATA.recipes.map((r) => ({
  c: r.code,
  t: r.title,
  th: r.theme,
  r: r.onedriveId,
  u: r.pdfUrl,
  k: r.keywords ?? "",
  d: r.documentType ?? "recipe",
  f: r.formatStatus ?? "standardized",
}));

// Eintragsart für den Typ-Filter: Feld documentType (recipe | collection | reference).
// Fehlt es (die 420 ursprünglichen Rezepte), gilt der Eintrag als Rezept.
const TYPE_LABELS = {
  recipe: "Rezepte",
  collection: "Sammlungen",
  reference: "Referenzen",
};

function compareCodes(a, b) {
  return a.c.localeCompare(b.c, "de", { numeric: true });
}

function compareTitles(a, b) {
  return a.t.localeCompare(b.t, "de", { sensitivity: "base", numeric: true }) || compareCodes(a, b);
}

// Bewertungs-Rang: gemocht (0), ohne Bewertung (1), nicht gemocht (2).
function ratingRank(rec, ratings) {
  const value = ratings[rec.c];
  if (value === "like") return 0;
  if (value === "dislike") return 2;
  return 1;
}

const MOBILE_QUERY = "(max-width: 640px)";

function useIsMobile() {
  const [mobile, setMobile] = useState(
    () => typeof window !== "undefined" && !!window.matchMedia && window.matchMedia(MOBILE_QUERY).matches,
  );
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const mq = window.matchMedia(MOBILE_QUERY);
    const update = () => setMobile(mq.matches);
    update();
    if (mq.addEventListener) {
      mq.addEventListener("change", update);
      return () => mq.removeEventListener("change", update);
    }
    mq.addListener(update);
    return () => mq.removeListener(update);
  }, []);
  return mobile;
}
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
  if (typeof rec.u === "string" && /^https:\/\//i.test(rec.u)) return rec.u;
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
  // Milchprodukte & Käse und Früchte hatten bisher beide dasselbe Blau wie Kräuter & Würzmittel.
  if (cat === "milch") return "#A16207";
  if (cat === "fruechte") return "#D6336C";
  if (cat === "ernaehrung") return theme.text.accentDeep;
  // "Backen & Vorrat": eigene, deckende Farbe. Der Rückgriff auf chart[3] ist halbtransparent
  // (fill.secondary); zusammen mit dem angehängten Alpha ergab das ein ungültiges
  // background, sodass nach dem Abwählen die schwarze Auswahlfarbe stehen blieb.
  if (cat === "vorrat") return "#8E44AD";
  return c[0] ?? chart[0];
}
function App() {
  const theme = useGrokTheme();
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState("all");
  const [picked, setPicked] = useState([]);
  const [ratings, setRatings] = useState({});
  const [hideDislikes, setHideDislikes] = useState(false);
  const [session, setSession] = useState(null);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authMode, setAuthMode] = useState("sign-in");
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authMessage, setAuthMessage] = useState("");
  const [savingRatings, setSavingRatings] = useState({});
  const [docType, setDocType] = useState("all");
  const [sortBy, setSortBy] = useState("code");
  const [intakeMessage, setIntakeMessage] = useState("");
  const isMobile = useIsMobile();
  const [chipsOpen, setChipsOpen] = useState(false);
  const backendConfigured = Boolean(
    window.__RECIPE_SUPABASE_CONFIG?.url && window.__RECIPE_SUPABASE_CONFIG?.anonKey,
  );
  useEffect(() => {
    let cancelled = false;
    async function restoreSession() {
      setAuthLoading(true);
      try {
        const saved = readStoredSession();
        if (!saved) return;
        const config = supabaseConfig();
        const active =
          saved.expires_at <= Math.floor(Date.now() / 1000) + 60
            ? await refreshStoredSession(config, saved)
            : saved;
        if (cancelled) return;
        setSession(active);
        const savedRatings = await loadRatings(config, active);
        if (cancelled) return;
        setRatings(savedRatings);
      } catch (error) {
        if (!cancelled) setAuthError(error.message);
      } finally {
        if (!cancelled) setAuthLoading(false);
      }
    }
    restoreSession();
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!session) return undefined;
    let cancelled = false;
    const syncRatings = async () => {
      try {
        const config = supabaseConfig();
        const active =
          session.expires_at <= Math.floor(Date.now() / 1000) + 60
            ? await refreshStoredSession(config, session)
            : session;
        if (cancelled) return;
        setSession(active);
        const latestRatings = await loadRatings(config, active);
        if (cancelled) return;
        setRatings(latestRatings);
        setAuthError("");
      } catch (error) {
        if (!cancelled) setAuthError(error.message);
      }
    };
    window.addEventListener("focus", syncRatings);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", syncRatings);
    };
  }, [session]);
  const queryToks = useMemo(() => norm(query).split(" ").filter(Boolean), [query]);
  const activeChips = useMemo(() => CHIPS.filter((c) => picked.includes(c.id)), [picked]);
  // Treffer ohne Typ-Filter (Basis für die Zähler im Typ-Filter).
  const baseResults = useMemo(() => {
    return RECIPES.filter((rec) => {
      if (topic !== "all" && rec.th !== Number(topic)) return false;
      if (queryToks.length > 0 && !recipeMatches(rec, queryToks)) return false;
      if (activeChips.length > 0 && !activeChips.every((c) => chipMatches(rec, c))) {
        return false;
      }
      return true;
    });
  }, [topic, queryToks, activeChips]);
  const typeCounts = useMemo(() => {
    const counts = { all: 0, recipe: 0, collection: 0, reference: 0 };
    for (const rec of baseResults) {
      counts.all += 1;
      if (counts[rec.d] !== undefined) counts[rec.d] += 1;
    }
    return counts;
  }, [baseResults]);
  const results = useMemo(() => {
    return baseResults.filter((rec) => {
      if (docType !== "all" && rec.d !== docType) return false;
      return true;
    });
  }, [baseResults, docType]);
  const visibleResults = useMemo(() => {
    const list = results.filter((rec) => !(hideDislikes && ratings[rec.c] === "dislike"));
    const sorted = [...list];
    if (sortBy === "title") {
      sorted.sort(compareTitles);
    } else if (sortBy === "theme") {
      sorted.sort((a, b) => a.th - b.th || compareCodes(a, b));
    } else if (sortBy === "rating") {
      sorted.sort((a, b) => ratingRank(a, ratings) - ratingRank(b, ratings) || compareCodes(a, b));
    } else {
      sorted.sort(compareCodes);
    }
    return sorted;
  }, [results, hideDislikes, ratings, sortBy]);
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
  const hasFilter =
    queryToks.length > 0 ||
    topic !== "all" ||
    picked.length > 0 ||
    hideDislikes ||
    docType !== "all";
  const toggleChip = (id) => {
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const submitAuth = async (event) => {
    event.preventDefault();
    setAuthError("");
    setAuthMessage("");
    setAuthLoading(true);
    try {
      const config = supabaseConfig();
      const isSignUp = authMode === "sign-up";
      const response = await supabaseRequest(
        config,
        isSignUp ? "/auth/v1/signup" : "/auth/v1/token?grant_type=password",
        { method: "POST", body: { email: authEmail.trim(), password: authPassword } },
      );
      if (!response?.access_token) {
        setAuthMode("sign-in");
        setAuthMessage("Konto erstellt. Bitte bestätige deine E-Mail und melde dich danach an.");
        return;
      }
      const nextSession = sessionFromResponse(response);
      persistSession(nextSession);
      setSession(nextSession);
      setRatings(await loadRatings(config, nextSession));
      setAuthPassword("");
      setAuthMessage(isSignUp ? "Konto erstellt und angemeldet." : "Angemeldet und Bewertungen synchronisiert.");
    } catch (error) {
      setAuthError(error.message);
    } finally {
      setAuthLoading(false);
    }
  };
  const signOut = async () => {
    setAuthError("");
    setAuthMessage("");
    setAuthLoading(true);
    try {
      const config = supabaseConfig();
      const active =
        session && session.expires_at <= Math.floor(Date.now() / 1000) + 60
          ? await refreshStoredSession(config, session)
          : session;
      if (active) {
        await supabaseRequest(config, "/auth/v1/logout", {
          method: "POST",
          accessToken: active.access_token,
        });
      }
    } catch (error) {
      // Auch wenn das Abmelden beim Server fehlschlägt, wird die lokale Sitzung gelöscht.
      setAuthError(error.message);
    } finally {
      try {
        window.localStorage.removeItem(RATING_SESSION_KEY);
      } catch {
        // localStorage kann blockiert sein; die Sitzung im Speicher wird trotzdem beendet.
      }
      setSession(null);
      setRatings({});
      setAuthPassword("");
      setAuthLoading(false);
    }
  };
  const syncRatings = async () => {
    if (!session) return;
    setAuthError("");
    setAuthLoading(true);
    try {
      const config = supabaseConfig();
      const active =
        session.expires_at <= Math.floor(Date.now() / 1000) + 60
          ? await refreshStoredSession(config, session)
          : session;
      setSession(active);
      setRatings(await loadRatings(config, active));
      setAuthMessage("Bewertungen synchronisiert.");
    } catch (error) {
      setAuthError(error.message);
    } finally {
      setAuthLoading(false);
    }
  };
  const toggleRating = async (recipeCode, rating) => {
    if (!session) return;
    setAuthError("");
    setAuthMessage("");
    setSavingRatings((previous) => ({ ...previous, [recipeCode]: true }));
    try {
      const config = supabaseConfig();
      const active =
        session.expires_at <= Math.floor(Date.now() / 1000) + 60
          ? await refreshStoredSession(config, session)
          : session;
      const nextRating = ratings[recipeCode] === rating ? null : rating;
      setSession(active);
      await storeRating(config, active, recipeCode, nextRating);
      setRatings((previous) => {
        const next = { ...previous };
        if (nextRating === null) delete next[recipeCode];
        else next[recipeCode] = nextRating;
        return next;
      });
    } catch (error) {
      setAuthError(error.message);
    } finally {
      setSavingRatings((previous) => ({ ...previous, [recipeCode]: false }));
    }
  };
  const resetFilters = () => {
    setQuery("");
    setTopic("all");
    setPicked([]);
    setHideDislikes(false);
    setDocType("all");
  };
  const startRecipeIntake = () => {
    const userAgent = navigator.userAgent || "";
    const isIPad = /iPad|iPhone|iPod/i.test(userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (isIPad) {
      setIntakeMessage("Das funktioniert nicht auf dem iPad oder iPhone. Bitte auf Mamas Windows-Laptop öffnen.");
      return;
    }
    if (!/Windows/i.test(userAgent)) {
      setIntakeMessage("Die Fotoverarbeitung ist nur auf Mamas Windows-Laptop eingerichtet.");
      return;
    }
    setIntakeMessage("Windows fragt möglicherweise, ob das Rezeptprogramm geöffnet werden darf. Falls kein Terminal erscheint, muss der Handler einmalig installiert werden.");
    window.location.href = "rezepte-intake://process";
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
        <div style={{ padding: "8px 0 12px" }}>
          <Button label="Neues Rezept aus Fotos erstellen" onClick={startRecipeIntake} />
          <p style={{ margin: "6px 0", color: theme.text.secondary }}>
            Alle Fotos im Eingangsordner werden gemeinsam zu einem Rezept verarbeitet.
          </p>
          {intakeMessage ? <p role="status">{intakeMessage}</p> : null}
        </div>
        <Input
          label="Zutaten"
          value={query}
          onChange={setQuery}
          placeholder="z. B. Lauch Kartoffel"
        />
        <div className="rz-filter-row">
          <Select label="Thema" value={topic} onChange={setTopic} options={themeOptions} />
          <Select
            label="Typ"
            value={docType}
            onChange={setDocType}
            options={[
              { value: "all", label: `Alle (${typeCounts.all})` },
              { value: "recipe", label: `${TYPE_LABELS.recipe} (${typeCounts.recipe})` },
              { value: "collection", label: `${TYPE_LABELS.collection} (${typeCounts.collection})` },
              { value: "reference", label: `${TYPE_LABELS.reference} (${typeCounts.reference})` },
            ]}
          />
          <Select
            label="Sortierung"
            value={sortBy}
            onChange={setSortBy}
            options={[
              { value: "code", label: "Rezeptnummer" },
              { value: "title", label: "Titel A–Z" },
              { value: "theme", label: "Thema" },
              { value: "rating", label: "Bewertung" },
            ]}
          />
        </div>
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
          className="rz-chips-col"
          style={{
            flex: "1 1 260px",
            maxWidth: 440,
          }}
        >
          {isMobile ? (
            <button
              type="button"
              className="rz-chips-toggle"
              aria-expanded={chipsOpen}
              aria-controls="rz-chips-panel"
              onClick={() => setChipsOpen((open) => !open)}
              style={{
                fontFamily: theme.font.family,
                fontSize: theme.font.body2.fontSize,
                color: theme.text.primary,
                border: `1px solid ${theme.border.subtle}`,
                background: theme.bg.base,
              }}
            >
              <span className="rz-chips-toggle-title">
                <span aria-hidden="true" className="rz-chips-chevron">
                  {chipsOpen ? "▾" : "▸"}
                </span>
                Häufige Zutaten
                {picked.length > 0 ? ` (${picked.length} ausgewählt)` : ""}
              </span>
              <span style={{ color: theme.text.secondary, fontSize: theme.font.caption.fontSize }}>
                {chipsOpen ? "Ausblenden" : "Einblenden"}
              </span>
            </button>
          ) : null}
          <div id="rz-chips-panel" className="rz-chips-panel" hidden={isMobile && !chipsOpen}>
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
        </div>
        <div
          className="rz-results-col"
          style={{
            flex: "2 1 420px",
            minWidth: 280,
          }}
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 8,
              marginBottom: 12,
              paddingBottom: 10,
              borderBottom: `1px solid ${theme.border.subtle}`,
            }}
          >
            {!backendConfigured ? (
              <span style={{ color: theme.text.secondary, fontSize: theme.font.caption.fontSize }}>
                Gerätesynchronisierung noch nicht eingerichtet. Supabase-Projekt-URL und öffentlichen Client-Key in index.html eintragen.
              </span>
            ) : session ? (
              <>
                <span style={{ color: theme.text.secondary, fontSize: theme.font.caption.fontSize, flex: "1 1 140px" }}>
                  Angemeldet: {session.user.email}
                </span>
                <Button label={authLoading ? "Synchronisiere …" : "Synchronisieren"} onClick={syncRatings} />
                <Button label="Abmelden" onClick={signOut} />
              </>
            ) : (
              <form
                onSubmit={submitAuth}
                className="rz-auth-form"
                style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, width: "100%" }}
              >
                <strong className="rz-auth-title" style={{ fontSize: theme.font.caption.fontSize, marginRight: 4 }}>
                  Ratings synchronisieren
                </strong>
                <input
                  className="rz-auth-input"
                  type="email"
                  autoComplete="email"
                  aria-label="E-Mail"
                  placeholder="E-Mail"
                  value={authEmail}
                  onChange={(event) => setAuthEmail(event.target.value)}
                  required
                  style={{
                    flex: "1 1 130px",
                    minWidth: 0,
                    padding: "6px 8px",
                    border: `1px solid ${theme.border.subtle}`,
                    borderRadius: theme.radius.sm,
                    background: theme.bg.base,
                    color: theme.text.primary,
                  }}
                />
                <input
                  className="rz-auth-input"
                  type="password"
                  autoComplete={authMode === "sign-up" ? "new-password" : "current-password"}
                  aria-label="Passwort"
                  placeholder="Passwort"
                  value={authPassword}
                  onChange={(event) => setAuthPassword(event.target.value)}
                  required
                  style={{
                    flex: "1 1 120px",
                    minWidth: 0,
                    padding: "6px 8px",
                    border: `1px solid ${theme.border.subtle}`,
                    borderRadius: theme.radius.sm,
                    background: theme.bg.base,
                    color: theme.text.primary,
                  }}
                />
                <button type="submit" className="rz-auth-btn" disabled={authLoading} style={{ padding: "6px 10px" }}>
                  {authLoading ? "Bitte warten …" : authMode === "sign-up" ? "Konto erstellen" : "Anmelden"}
                </button>
                <button
                  type="button"
                  className="rz-auth-btn"
                  disabled={authLoading}
                  onClick={() => setAuthMode(authMode === "sign-up" ? "sign-in" : "sign-up")}
                  style={{ padding: "6px 10px" }}
                >
                  {authMode === "sign-up" ? "Zum Login" : "Registrieren"}
                </button>
              </form>
            )}
            {authMessage ? (
              <span role="status" style={{ flexBasis: "100%", color: theme.text.secondary, fontSize: theme.font.caption.fontSize }}>
                {authMessage}
              </span>
            ) : null}
            {authError ? (
              <span role="alert" style={{ flexBasis: "100%", color: theme.dataviz.negative, fontSize: theme.font.caption.fontSize }}>
                {authError}
              </span>
            ) : null}
          </div>
          {results.length > 0 ? (
            <Section heading="Ergebnisse">
              <div
                className="rz-results-bar"
                style={{
                  display: "flex",
                  flexWrap: "nowrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  marginBottom: 8,
                }}
              >
                <span className="rz-results-count">{`${visibleResults.length} Treffer`}</span>
                <div className="rz-results-options">
                  <label className="rz-check" style={{ fontSize: theme.font.caption.fontSize }}>
                    <input
                      type="checkbox"
                      checked={hideDislikes}
                      onChange={(event) => setHideDislikes(event.target.checked)}
                    />
                    Dislikes ausblenden
                  </label>
                </div>
              </div>
              <div className="rz-table-wrap" style={{ overflowX: "auto" }}>
                <table
                  className="rz-table"
                  style={{
                    width: "100%",
                    borderCollapse: "collapse",
                    fontFamily: theme.font.family,
                    fontSize: theme.font.body2.fontSize,
                    lineHeight: theme.font.body2.lineHeight,
                  }}
                >
                  <thead>
                    <tr className="rz-head-row" style={{ textAlign: "left" }}>
                      <th scope="col" style={{ padding: "7px 8px 7px 0", fontWeight: theme.weight.semibold }}>Rezept</th>
                      <th scope="col" className="rz-col-theme" style={{ padding: "7px 8px", fontWeight: theme.weight.semibold }}>Thema</th>
                      <th scope="col" style={{ padding: "7px 0 7px 8px", fontWeight: theme.weight.semibold, textAlign: "right" }}>
                        Bewertung
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleResults.length === 0 ? (
                      <tr>
                        <td colSpan={3} style={{ padding: "12px 0", color: theme.text.secondary }}>
                          Keine Treffer mit dem aktuellen Filter.
                        </td>
                      </tr>
                    ) : null}
                    {visibleResults.map((rec) => {
                  const url = pdfUrl(rec);
                  const mark = themeMark(theme, rec.th);
                  const label = recordLabel(rec);
                  return (
                    <tr key={rec.c} className="rz-row">
                      <td className="rz-col-recipe" style={{ padding: "4px 8px 4px 0", verticalAlign: "middle" }}>
                        <div
                          className="rz-recipe-line"
                          title={[rec.t, rec.c, label].filter(Boolean).join(" · ")}
                        >
                          {url ? (
                            <a
                              className="rz-recipe-title"
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{ color: theme.text.primary, textDecoration: "none" }}
                            >
                              {rec.t}
                            </a>
                          ) : (
                            <span className="rz-recipe-title">{rec.t}</span>
                          )}
                          <span
                            className="rz-recipe-code"
                            style={{ color: theme.text.tertiary, fontSize: theme.font.caption.fontSize }}
                          >
                            {rec.c}
                          </span>
                          {label ? (
                            <span
                              className="rz-recipe-label"
                              style={{ color: theme.text.tertiary, fontSize: theme.font.caption.fontSize }}
                            >
                              {label}
                            </span>
                          ) : null}
                          {!url ? (
                            <span
                              className="rz-recipe-nolink"
                              style={{ color: theme.text.tertiary, fontSize: theme.font.caption.fontSize }}
                            >
                              kein PDF-Link
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="rz-col-theme" style={{ padding: "4px 8px", verticalAlign: "middle", whiteSpace: "nowrap" }}>
                        <span
                          aria-label={THEMES[rec.th]}
                          title={THEMES[rec.th]}
                          style={{
                            display: "inline-block",
                            width: 8,
                            height: 8,
                            borderRadius: theme.radius.full,
                            background: mark,
                            marginRight: 6,
                          }}
                        />
                        {THEMES[rec.th]}
                      </td>
                      <td className="rz-col-rating" style={{ padding: "2px 0 2px 8px", verticalAlign: "middle", textAlign: "right", whiteSpace: "nowrap" }}>
                        {["like", "dislike"].map((rating) => {
                          const selected = ratings[rec.c] === rating;
                          const color = rating === "like" ? theme.dataviz.categorical[0] : theme.dataviz.negative;
                          const label =
                            rating === "like"
                              ? "Als ausprobiert und gemocht markieren"
                              : "Als ausprobiert und nicht gemocht markieren";
                          return (
                            <button
                              key={rating}
                              type="button"
                              className="rz-rating-btn"
                              aria-label={label}
                              aria-pressed={selected}
                              title={`${label}${selected ? " — erneut klicken zum Entfernen" : ""}`}
                              disabled={!session || authLoading || savingRatings[rec.c]}
                              onClick={() => toggleRating(rec.c, rating)}
                              style={{
                                minWidth: 32,
                                minHeight: 32,
                                marginLeft: 4,
                                padding: "4px 6px",
                                border: `1px solid ${selected ? color : theme.border.subtle}`,
                                borderRadius: theme.radius.sm,
                                background: selected ? color : "transparent",
                                color: selected ? theme.text.onPrimary : theme.text.secondary,
                                cursor: session ? "pointer" : "not-allowed",
                                opacity: session ? 1 : 0.55,
                              }}
                            >
                              {rating === "like" ? "👍" : "👎"}
                            </button>
                          );
                        })}
                      </td>
                    </tr>
                  );
                })}
                  </tbody>
                </table>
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
