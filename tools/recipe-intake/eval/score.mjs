// Error metrics for comparing a transcription with a hand-checked ground truth.
export function normalizeForScoring(text) {
  return String(text || "")
    .replace(/[•▪■·*]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function distance(a, b) {
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = previous[j];
      previous[j] = Math.min(
        previous[j] + 1,
        previous[j - 1] + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return previous[b.length];
}

export function scoreTranscription(truth, candidate) {
  const expected = normalizeForScoring(truth);
  const actual = normalizeForScoring(candidate);
  const expectedWords = expected.split(" ");
  const actualWords = actual.split(" ");
  const charErrors = distance([...expected], [...actual]);
  const wordErrors = distance(expectedWords, actualWords);
  return {
    charErrors,
    charRate: charErrors / Math.max(1, expected.length),
    wordErrors,
    wordRate: wordErrors / Math.max(1, expectedWords.length),
  };
}

export function wrongWords(truth, candidate) {
  const known = new Set(normalizeForScoring(truth).split(" "));
  return normalizeForScoring(candidate).split(" ").filter((word) => !known.has(word));
}
