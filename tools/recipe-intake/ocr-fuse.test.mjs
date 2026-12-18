import test from "node:test";
import assert from "node:assert/strict";
import {
  bestVariant,
  correctToken,
  fuseObservations,
  graftLine,
  pickWord,
  polishRecipeText,
  readingOrderText,
  repairLineOrder,
} from "./ocr-fuse.mjs";

test("alternate readings prefer real fractions, units and umlauts", () => {
  assert.equal(bestVariant(["55 °C betragt.", "55 °C beträgt."]), "55 °C beträgt.");
  assert.equal(bestVariant(["Fleisch: Ôl in einer Bratpfanne", "Fleisch: Öl in einer Bratpfanne"]), "Fleisch: Öl in einer Bratpfanne");
  assert.equal(bestVariant(["• 2 dI Aceto balsamico bianco", "• ½ dI Aceto balsamico bianco"]), "• ½ dI Aceto balsamico bianco");
  assert.equal(
    bestVariant(["sein • 1½ EL Zucker • ¼ TL Salz", "seln • 1½ EL Zucker • ¼ TL Salz"]),
    "seln • 1½ EL Zucker • ¼ TL Salz",
  );
  assert.equal(
    bestVariant(["Schäkle tiffe Frische", "Schärfe trifft Frische"]),
    "Schärfe trifft Frische",
  );
  assert.equal(
    bestVariant(["mit wenig Vanille-Hollandaise aut", "mit wenig Vanille-Hollandaise auf"]),
    "mit wenig Vanille-Hollandaise auf",
  );
  assert.equal(bestVariant(["Dasbrauchts", "Das brauchts"]), "Das brauchts");
  assert.equal(bestVariant(["Lacky eine fruchtige,", "Lacks eine /ruchtige,"]), "Lachs eine fruchtige,");
  assert.equal(bestVariant(["/estliche Note", "lestliche Note"]), "festliche Note");
  assert.equal(
    bestVariant(["dessen ist li", "Centessen ist Liebe"]),
    "Geniessen ist Liebe",
  );
  assert.equal(correctToken("Lachy"), "Lachs");
  assert.equal(correctToken("restliche"), "restliche");
  assert.equal(bestVariant([
    "den vorgewärmten Tellern",
    "den vorgewärmen Tellern",
    "den vorgewärmten Tellen",
    "den vorgewärmte Tellern",
  ]), "den vorgewärmten Tellern");
  assert.equal(bestVariant(["• ½ dI Weisswein", "• ½ dl Weisswein", "• 1½ dl Weisswein"]), "• ½ dl Weisswein");
  assert.equal(bestVariant(["mi Vanille-Hollandaise", "mit Vanille-Hollandaise"]), "mit Vanille-Hollandaise");
});

test("line fusion keeps one-and-a-half hours and repairs a misread half decilitre", () => {
  assert.equal(
    graftLine("Niedergaren: Ca. 1½ Std. in der", "Niedergaren: Ca. 1/2 Std. in der"),
    "Niedergaren: Ca. 1½ Std. in der",
  );
  assert.equal(graftLine("• ½ dI Aceto balsamico bianco", "1/2 dl Aceto balsamico bianco"), "• ½ dl Aceto balsamico bianco");
  assert.equal(pickWord("aut", "auf"), "auf");
  assert.equal(
    graftLine("sein • 1½ EL Zucker • ¼ TL Salz • 2 Birnen, ent-", "sein 1/ EL Zucker TL Salz 2 Birnen, ent-"),
    "sein • 1½ EL Zucker • ¼ TL Salz • 2 Birnen, ent-",
  );
});

test("dictionary repair fixes a unique one-edit cooking word and leaves real words alone", () => {
  assert.equal(correctToken("verleiken"), "verleihen");
  assert.equal(correctToken("oben"), "oben");
  assert.equal(correctToken("Salz"), "Salz");
  assert.equal(correctToken("Bund"), "Bund");
  assert.equal(correctToken("allen"), "allen");
  assert.equal(correctToken("Sieb"), "Sieb");
});

test("polish joins hyphenation, splits bullets and spaces units", () => {
  assert.equal(
    polishRecipeText("3 Kardamomkap-\nseln • 1½EL Zucker • ¼ TL Salz\n1EL Olivenöl\nLachsrü - ckenfilet\n1/2 dl Weisswein"),
    "3 Kardamomkapseln\n1½ EL Zucker\n¼ TL Salz\n1 EL Olivenöl\nLachsrückenfilet\n½ dl Weisswein",
  );
});

test("the title above the ingredient list leads, including a short second line", () => {
  const ordered = readingOrderText([
    { text: "Schärfe trifft Frische", box: { x: 0.05, y: 0.42, width: 0.2, height: 0.2 } },
    { text: "Lachs mit Birnen und", box: { x: 0.1, y: 0.58, width: 0.28, height: 0.03 } },
    { text: "Meerrettich", box: { x: 0.1, y: 0.62, width: 0.16, height: 0.025 } },
    { text: "40 Min.", box: { x: 0.1, y: 0.66, width: 0.1, height: 0.02 } },
    { text: "Das brauchts für 4 Personen", box: { x: 0.1, y: 0.72, width: 0.3, height: 0.02 } },
    { text: "1½ EL Zucker", box: { x: 0.1, y: 0.78, width: 0.2, height: 0.02 } },
    { text: "Und so wirds gemacht", box: { x: 0.5, y: 0.58, width: 0.3, height: 0.02 } },
    { text: "Petersilie pürieren.", box: { x: 0.5, y: 0.62, width: 0.3, height: 0.02 } },
    { text: "Birnen köcheln.", box: { x: 0.5, y: 0.66, width: 0.28, height: 0.02 } },
    { text: "Lachs salzen.", box: { x: 0.5, y: 0.7, width: 0.25, height: 0.02 } },
  ]);
  assert.equal(ordered.title, "Lachs mit Birnen und Meerrettich");
  assert.match(ordered.text, /^Lachs mit Birnen und Meerrettich\n/);
  assert.match(ordered.text, /1½ EL Zucker/);
  assert.match(ordered.text, /Und so wirds gemacht/);
});

test("a centred headline above the servings line is the title", () => {
  const ordered = readingOrderText([
    { text: "Für 4 Personen", box: { x: 0.12, y: 0.29, width: 0.09, height: 0.009 } },
    { text: "Chateaubriand", box: { x: 0.32, y: 0.19, width: 0.32, height: 0.039 } },
    { text: "mit Vanille-Hollandaise", box: { x: 0.23, y: 0.22, width: 0.5, height: 0.05 } },
    { text: "Das brauchts", box: { x: 0.11, y: 0.37, width: 0.08, height: 0.009 } },
    { text: "800 g Rindsfilet", box: { x: 0.1, y: 0.4, width: 0.2, height: 0.012 } },
    { text: "Niedergaren: Ca. 1½ Std. in der", box: { x: 0.33, y: 0.4, width: 0.25, height: 0.012 } },
  ]);
  assert.equal(ordered.title, "Chateaubriand mit Vanille-Hollandaise");
  assert.match(ordered.text, /^Chateaubriand mit Vanille-Hollandaise\n/);
});

test("overlapping readings combine the fraction from one box with the unit from the other", () => {
  const fused = fuseObservations(
    [{ text: "1/2 dl Aceto", x: 0.1, y: 0.5, w: 0.3, h: 0.02 }],
    [{ text: "2 dI Aceto", alts: ["2 dI Aceto", "½ dI Aceto"], x: 0.1, y: 0.5, w: 0.3, h: 0.02 }],
  );
  assert.equal(fused[0].text, "½ dl Aceto");
});

test("a wrapped line read back to front is restored in printed order", () => {
  const repaired = repairLineOrder(
    [{
      text: "erhitzen. Fleisch würzen, Fleisch: Öl in einer Bratpfanne",
      box: { x: 0.3, y: 0.4, width: 0.3, height: 0.02 },
    }],
    [
      { text: "Fleisch: Öl in einer Bratpfanne", x: 0.3, y: 0.4, w: 0.25, h: 0.012 },
      { text: "erhitzen. Fleisch würzen,", x: 0.3, y: 0.42, w: 0.2, h: 0.012 },
    ],
  );
  assert.deepEqual(repaired.map((item) => item.text), [
    "Fleisch: Öl in einer Bratpfanne",
    "erhitzen. Fleisch würzen,",
  ]);
});

test("a short accurate line does not swallow the following line", () => {
  const fused = fuseObservations(
    [{ text: "Niedergaren: Ca. 1/2 Std. in der Mitte des auf 80 °C vorgeheizten", x: 0.3, y: 0.3, w: 0.4, h: 0.04 }],
    [{ text: "Niedergaren: Ca. 1½ Std. in der", alts: ["Niedergaren: Ca. 1½ Std. in der"], x: 0.3, y: 0.3, w: 0.4, h: 0.02 }],
  );
  assert.deepEqual(fused.map((item) => item.text), ["Niedergaren: Ca. 1½ Std. in der"]);
});
