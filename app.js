const DATA_URL = new URL("./data/recipes.json", import.meta.url);
async function loadData() {
  const response = await fetch(DATA_URL, {
    cache: "no-cache"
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
  const categoryDifference = (CATEGORY_ORDER.get(a.cat) ?? Number.MAX_SAFE_INTEGER) - (CATEGORY_ORDER.get(b.cat) ?? Number.MAX_SAFE_INTEGER);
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
    throw new Error("Supabase ist noch nicht konfiguriert. Bitte Projekt-URL und \xF6ffentlichen Client-Key in index.html eintragen.");
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error("Die Supabase-Projekt-URL ist ung\xFCltig.");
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
      ...accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
      ...body === void 0 ? {} : { "Content-Type": "application/json" },
      ...headers
    },
    body: body === void 0 ? void 0 : JSON.stringify(body)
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
    throw new Error("Supabase hat keine vollst\xE4ndige Sitzung zur\xFCckgegeben.");
  }
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at ?? Math.floor(Date.now() / 1e3) + (data.expires_in ?? 3600),
    user: data.user
  };
}
function readStoredSession() {
  const value = window.localStorage.getItem(RATING_SESSION_KEY);
  if (!value) return null;
  const session = JSON.parse(value);
  if (!session?.access_token || !session?.refresh_token || !session?.user?.id || !Number.isFinite(session?.expires_at)) {
    throw new Error("Die gespeicherte Anmeldung ist ung\xFCltig. Bitte abmelden und erneut anmelden.");
  }
  return session;
}
function persistSession(session) {
  window.localStorage.setItem(RATING_SESSION_KEY, JSON.stringify(session));
}
async function refreshStoredSession(config, session) {
  const response = await supabaseRequest(config, "/auth/v1/token?grant_type=refresh_token", {
    method: "POST",
    body: { refresh_token: session.refresh_token }
  });
  const refreshed = sessionFromResponse(response);
  persistSession(refreshed);
  return refreshed;
}
async function loadRatings(config, session) {
  const endpoint = `/rest/v1/recipe_ratings?select=recipe_code,rating&user_id=eq.${encodeURIComponent(session.user.id)}`;
  const rows = await supabaseRequest(config, endpoint, { accessToken: session.access_token });
  if (!Array.isArray(rows)) throw new Error("Supabase hat eine ung\xFCltige Rating-Liste zur\xFCckgegeben.");
  return Object.fromEntries(rows.map((row) => [row.recipe_code, row.rating]));
}
async function storeRating(config, session, recipeCode, rating) {
  const filter = `user_id=eq.${encodeURIComponent(session.user.id)}&recipe_code=eq.${encodeURIComponent(recipeCode)}`;
  if (rating === null) {
    await supabaseRequest(config, `/rest/v1/recipe_ratings?${filter}`, {
      method: "DELETE",
      accessToken: session.access_token
    });
    return;
  }
  await supabaseRequest(config, "/rest/v1/recipe_ratings?on_conflict=user_id,recipe_code", {
    method: "POST",
    body: { user_id: session.user.id, recipe_code: recipeCode, rating },
    accessToken: session.access_token,
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" }
  });
}
const RECIPES = DATA.recipes.map((r) => ({
  c: r.code,
  t: r.title,
  th: r.theme,
  r: r.onedriveId,
  k: r.keywords ?? "",
  d: r.documentType ?? "recipe",
  f: r.formatStatus ?? "standardized"
}));
const UMLAUT = {
  \u00E4: "ae",
  \u00F6: "oe",
  \u00FC: "ue",
  \u00DF: "ss",
  \u00E0: "a",
  \u00E1: "a",
  \u00E2: "a",
  \u00E8: "e",
  \u00E9: "e",
  \u00EA: "e",
  \u00EB: "e",
  \u00EC: "i",
  \u00ED: "i",
  \u00EE: "i",
  \u00EF: "i",
  \u00F2: "o",
  \u00F3: "o",
  \u00F4: "o",
  \u00F9: "u",
  \u00FA: "u",
  \u00FB: "u",
  \u00E7: "c"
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
  return words.filter(
    (w) => queryToks.some((q) => variants(q).some((qv) => variants(w).some((wv) => tokenMatches(wv, qv))))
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
  return labels.join(" \xB7 ");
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
    theme.dataviz.other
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
  if (cat === "fruechte") return theme.dataviz.sequential[2] ?? c[0] ?? theme.text.accentDeep;
  if (cat === "ernaehrung") return theme.text.accentDeep;
  return chart[3] ?? theme.text.accentDeep;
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
  const backendConfigured = Boolean(
    window.__RECIPE_SUPABASE_CONFIG?.url && window.__RECIPE_SUPABASE_CONFIG?.anonKey
  );
  useEffect(() => {
    let cancelled = false;
    async function restoreSession() {
      setAuthLoading(true);
      try {
        const saved = readStoredSession();
        if (!saved) return;
        const config = supabaseConfig();
        const active = saved.expires_at <= Math.floor(Date.now() / 1e3) + 60 ? await refreshStoredSession(config, saved) : saved;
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
    if (!session) return void 0;
    let cancelled = false;
    const syncRatings2 = async () => {
      try {
        const config = supabaseConfig();
        const active = session.expires_at <= Math.floor(Date.now() / 1e3) + 60 ? await refreshStoredSession(config, session) : session;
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
    window.addEventListener("focus", syncRatings2);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", syncRatings2);
    };
  }, [session]);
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
  const visibleResults = useMemo(
    () => results.filter((rec) => !(hideDislikes && ratings[rec.c] === "dislike")),
    [results, hideDislikes, ratings]
  );
  const themeOptions = [
    {
      value: "all",
      label: "Alle Themen"
    },
    ...Object.keys(THEMES).map((k) => ({
      value: k,
      label: `${k.padStart(2, "0")} ${THEMES[Number(k)]}`
    }))
  ];
  const hasFilter = queryToks.length > 0 || topic !== "all" || picked.length > 0 || hideDislikes;
  const toggleChip = (id) => {
    setPicked((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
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
        { method: "POST", body: { email: authEmail.trim(), password: authPassword } }
      );
      if (!response?.access_token) {
        setAuthMode("sign-in");
        setAuthMessage("Konto erstellt. Bitte best\xE4tige deine E-Mail und melde dich danach an.");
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
      const active = session.expires_at <= Math.floor(Date.now() / 1e3) + 60 ? await refreshStoredSession(config, session) : session;
      setSession(active);
      await supabaseRequest(config, "/auth/v1/logout", {
        method: "POST",
        accessToken: active.access_token
      });
      window.localStorage.removeItem(RATING_SESSION_KEY);
      setSession(null);
      setRatings({});
      setAuthPassword("");
    } catch (error) {
      setAuthError(error.message);
    } finally {
      setAuthLoading(false);
    }
  };
  const syncRatings = async () => {
    if (!session) return;
    setAuthError("");
    setAuthLoading(true);
    try {
      const config = supabaseConfig();
      const active = session.expires_at <= Math.floor(Date.now() / 1e3) + 60 ? await refreshStoredSession(config, session) : session;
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
      const active = session.expires_at <= Math.floor(Date.now() / 1e3) + 60 ? await refreshStoredSession(config, session) : session;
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
  };
  return /* @__PURE__ */ React.createElement(
    Page,
    {
      title: "Zutatensuche Ungekocht",
      summary: "Rezepte, Sammlungen und Referenz-PDFs durchsuchen. Mehrere W\xF6rter und ausgew\xE4hlte Zutaten m\xFCssen alle vorkommen. Verkn\xFCpfte PDFs \xF6ffnen in OneDrive; fehlende PDF-Links sind markiert.",
      width: "wide"
    },
    /* @__PURE__ */ React.createElement(
      "div",
      {
        style: {
          position: "sticky",
          top: 0,
          zIndex: 2,
          background: theme.bg.base,
          paddingTop: 4,
          paddingBottom: 12,
          borderBottom: `1px solid ${theme.border.subtle}`
        }
      },
      /* @__PURE__ */ React.createElement(
        Input,
        {
          label: "Zutaten",
          value: query,
          onChange: setQuery,
          placeholder: "z. B. Lauch Kartoffel"
        }
      ),
      /* @__PURE__ */ React.createElement(Select, { label: "Thema", value: topic, onChange: setTopic, options: themeOptions })
    ),
    /* @__PURE__ */ React.createElement(
      "div",
      {
        style: {
          display: "flex",
          flexWrap: "wrap",
          gap: 24,
          alignItems: "flex-start"
        }
      },
      /* @__PURE__ */ React.createElement(
        "div",
        {
          style: {
            flex: "1 1 260px",
            maxWidth: 440
          }
        },
        /* @__PURE__ */ React.createElement(Section, { heading: "H\xE4ufige Zutaten", collapsible: true, defaultOpen: true }, /* @__PURE__ */ React.createElement(
          "div",
          {
            style: {
              display: "flex",
              flexWrap: "wrap",
              gap: 10,
              marginBottom: 12,
              alignItems: "center"
            }
          },
          CAT_LABELS.map((cat) => {
            const color = catColor(theme, cat.id);
            return /* @__PURE__ */ React.createElement(
              "div",
              {
                key: cat.id,
                style: {
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  fontFamily: theme.font.family,
                  fontSize: theme.font.caption.fontSize,
                  lineHeight: theme.font.caption.lineHeight,
                  letterSpacing: theme.font.caption.letterSpacing,
                  fontVariationSettings: theme.font.caption.fontVariationSettings,
                  color: theme.text.secondary
                }
              },
              /* @__PURE__ */ React.createElement(
                "span",
                {
                  style: {
                    width: 8,
                    height: 8,
                    borderRadius: theme.radius.full,
                    background: color,
                    flexShrink: 0
                  }
                }
              ),
              cat.label
            );
          })
        ), /* @__PURE__ */ React.createElement(
          "div",
          {
            style: {
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              marginBottom: hasFilter ? 12 : 0
            }
          },
          CHIPS.map((chip) => {
            const on = picked.includes(chip.id);
            const color = catColor(theme, chip.cat);
            return /* @__PURE__ */ React.createElement(
              "button",
              {
                key: chip.id,
                type: "button",
                onClick: () => toggleChip(chip.id),
                style: {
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
                  cursor: "pointer"
                }
              },
              /* @__PURE__ */ React.createElement(
                "span",
                {
                  style: {
                    width: 8,
                    height: 8,
                    borderRadius: theme.radius.full,
                    background: color,
                    flexShrink: 0,
                    boxShadow: on ? `0 0 0 1px ${theme.text.onPrimary}` : void 0
                  }
                }
              ),
              on ? `\u2713 ${chip.label}` : chip.label
            );
          })
        ), hasFilter ? /* @__PURE__ */ React.createElement(Button, { label: "Zur\xFCcksetzen", onClick: resetFilters }) : null)
      ),
      /* @__PURE__ */ React.createElement(
        "div",
        {
          style: {
            flex: "2 1 420px",
            minWidth: 280
          }
        },
        /* @__PURE__ */ React.createElement(
          "div",
          {
            style: {
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 8,
              marginBottom: 12,
              paddingBottom: 10,
              borderBottom: `1px solid ${theme.border.subtle}`
            }
          },
          !backendConfigured ? /* @__PURE__ */ React.createElement("span", { style: { color: theme.text.secondary, fontSize: theme.font.caption.fontSize } }, "Ger\xE4tesynchronisierung noch nicht eingerichtet. Supabase-Projekt-URL und \xF6ffentlichen Client-Key in index.html eintragen.") : session ? /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("span", { style: { color: theme.text.secondary, fontSize: theme.font.caption.fontSize, flex: "1 1 140px" } }, "Angemeldet: ", session.user.email), /* @__PURE__ */ React.createElement(Button, { label: authLoading ? "Synchronisiere \u2026" : "Synchronisieren", onClick: syncRatings }), /* @__PURE__ */ React.createElement(Button, { label: "Abmelden", onClick: signOut })) : /* @__PURE__ */ React.createElement(
            "form",
            {
              onSubmit: submitAuth,
              style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, width: "100%" }
            },
            /* @__PURE__ */ React.createElement("strong", { style: { fontSize: theme.font.caption.fontSize, marginRight: 4 } }, "Ratings synchronisieren"),
            /* @__PURE__ */ React.createElement(
              "input",
              {
                type: "email",
                autoComplete: "email",
                "aria-label": "E-Mail",
                placeholder: "E-Mail",
                value: authEmail,
                onChange: (event) => setAuthEmail(event.target.value),
                required: true,
                style: {
                  flex: "1 1 130px",
                  minWidth: 0,
                  padding: "6px 8px",
                  border: `1px solid ${theme.border.subtle}`,
                  borderRadius: theme.radius.sm,
                  background: theme.bg.base,
                  color: theme.text.primary
                }
              }
            ),
            /* @__PURE__ */ React.createElement(
              "input",
              {
                type: "password",
                autoComplete: authMode === "sign-up" ? "new-password" : "current-password",
                "aria-label": "Passwort",
                placeholder: "Passwort",
                value: authPassword,
                onChange: (event) => setAuthPassword(event.target.value),
                required: true,
                style: {
                  flex: "1 1 120px",
                  minWidth: 0,
                  padding: "6px 8px",
                  border: `1px solid ${theme.border.subtle}`,
                  borderRadius: theme.radius.sm,
                  background: theme.bg.base,
                  color: theme.text.primary
                }
              }
            ),
            /* @__PURE__ */ React.createElement("button", { type: "submit", disabled: authLoading, style: { padding: "6px 10px" } }, authLoading ? "Bitte warten \u2026" : authMode === "sign-up" ? "Konto erstellen" : "Anmelden"),
            /* @__PURE__ */ React.createElement(
              "button",
              {
                type: "button",
                disabled: authLoading,
                onClick: () => setAuthMode(authMode === "sign-up" ? "sign-in" : "sign-up"),
                style: { padding: "6px 10px" }
              },
              authMode === "sign-up" ? "Zum Login" : "Registrieren"
            )
          ),
          authMessage ? /* @__PURE__ */ React.createElement("span", { role: "status", style: { flexBasis: "100%", color: theme.text.secondary, fontSize: theme.font.caption.fontSize } }, authMessage) : null,
          authError ? /* @__PURE__ */ React.createElement("span", { role: "alert", style: { flexBasis: "100%", color: theme.dataviz.negative, fontSize: theme.font.caption.fontSize } }, authError) : null
        ),
        results.length > 0 ? /* @__PURE__ */ React.createElement(Section, { heading: "Ergebnisse" }, /* @__PURE__ */ React.createElement(
          "div",
          {
            style: {
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              marginBottom: 8
            }
          },
          /* @__PURE__ */ React.createElement(Text, null, `${visibleResults.length} Treffer`),
          /* @__PURE__ */ React.createElement("label", { style: { display: "inline-flex", alignItems: "center", gap: 6, fontSize: theme.font.caption.fontSize } }, /* @__PURE__ */ React.createElement(
            "input",
            {
              type: "checkbox",
              checked: hideDislikes,
              onChange: (event) => setHideDislikes(event.target.checked)
            }
          ), "Dislikes ausblenden")
        ), /* @__PURE__ */ React.createElement("div", { style: { overflowX: "auto" } }, /* @__PURE__ */ React.createElement(
          "table",
          {
            style: {
              width: "100%",
              borderCollapse: "collapse",
              fontFamily: theme.font.family,
              fontSize: theme.font.body2.fontSize,
              lineHeight: theme.font.body2.lineHeight
            }
          },
          /* @__PURE__ */ React.createElement("thead", null, /* @__PURE__ */ React.createElement("tr", { style: { borderBottom: `1px solid ${theme.border.subtle}`, textAlign: "left" } }, /* @__PURE__ */ React.createElement("th", { scope: "col", style: { padding: "7px 8px 7px 0", fontWeight: theme.weight.semibold } }, "Rezept"), /* @__PURE__ */ React.createElement("th", { scope: "col", style: { padding: "7px 8px", fontWeight: theme.weight.semibold } }, "Thema"), /* @__PURE__ */ React.createElement("th", { scope: "col", style: { padding: "7px 0 7px 8px", fontWeight: theme.weight.semibold, textAlign: "right" } }, "Bewertung"))),
          /* @__PURE__ */ React.createElement("tbody", null, visibleResults.length === 0 ? /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("td", { colSpan: 3, style: { padding: "12px 0", color: theme.text.secondary } }, "Keine Treffer mit dem aktuellen Filter.")) : null, visibleResults.map((rec) => {
            const url = pdfUrl(rec);
            const hits = matchingKeywords(rec, highlightToks);
            const mark = themeMark(theme, rec.th);
            const label = recordLabel(rec);
            return /* @__PURE__ */ React.createElement("tr", { key: rec.c, style: { borderBottom: `1px solid ${theme.border.subtle}` } }, /* @__PURE__ */ React.createElement("td", { style: { padding: "8px 8px 8px 0", verticalAlign: "top" } }, url ? /* @__PURE__ */ React.createElement(
              "a",
              {
                href: url,
                target: "_blank",
                rel: "noopener noreferrer",
                style: { color: theme.text.primary, textDecoration: "none" }
              },
              rec.t
            ) : /* @__PURE__ */ React.createElement("span", null, rec.t), /* @__PURE__ */ React.createElement("div", { style: { marginTop: 2, color: theme.text.tertiary, fontSize: theme.font.caption.fontSize } }, rec.c, label ? ` \xB7 ${label}` : ""), hits.length > 0 ? /* @__PURE__ */ React.createElement("div", { style: { marginTop: 2, color: theme.text.tertiary, fontSize: theme.font.caption.fontSize } }, hits.slice(0, 6).join(" \xB7 ")) : null, !url ? /* @__PURE__ */ React.createElement("div", { style: { marginTop: 2, color: theme.text.tertiary, fontSize: theme.font.caption.fontSize } }, "PDF-Link noch nicht hinterlegt") : null), /* @__PURE__ */ React.createElement("td", { style: { padding: "8px", verticalAlign: "top", whiteSpace: "nowrap" } }, /* @__PURE__ */ React.createElement(
              "span",
              {
                "aria-label": THEMES[rec.th],
                title: THEMES[rec.th],
                style: {
                  display: "inline-block",
                  width: 8,
                  height: 8,
                  borderRadius: theme.radius.full,
                  background: mark,
                  marginRight: 6
                }
              }
            ), THEMES[rec.th]), /* @__PURE__ */ React.createElement("td", { style: { padding: "8px 0 8px 8px", verticalAlign: "top", textAlign: "right", whiteSpace: "nowrap" } }, ["like", "dislike"].map((rating) => {
              const selected = ratings[rec.c] === rating;
              const color = rating === "like" ? theme.dataviz.categorical[0] : theme.dataviz.negative;
              const label2 = rating === "like" ? "Als ausprobiert und gemocht markieren" : "Als ausprobiert und nicht gemocht markieren";
              return /* @__PURE__ */ React.createElement(
                "button",
                {
                  key: rating,
                  type: "button",
                  "aria-label": label2,
                  "aria-pressed": selected,
                  title: `${label2}${selected ? " \u2014 erneut klicken zum Entfernen" : ""}`,
                  disabled: !session || authLoading || savingRatings[rec.c],
                  onClick: () => toggleRating(rec.c, rating),
                  style: {
                    minWidth: 32,
                    minHeight: 32,
                    marginLeft: 4,
                    padding: "4px 6px",
                    border: `1px solid ${selected ? color : theme.border.subtle}`,
                    borderRadius: theme.radius.sm,
                    background: selected ? color : "transparent",
                    color: selected ? theme.text.onPrimary : theme.text.secondary,
                    cursor: session ? "pointer" : "not-allowed",
                    opacity: session ? 1 : 0.55
                  }
                },
                rating === "like" ? "\u{1F44D}" : "\u{1F44E}"
              );
            })));
          }))
        ))) : null
      )
    ),
    /* @__PURE__ */ React.createElement(BackToTop, { label: "Nach oben" })
  );
}
export {
  App as default
};
