"use strict";

const elements = {
  status: document.querySelector("#status"),
  jobs: document.querySelector("#jobs"),
  empty: document.querySelector("#empty"),
  editor: document.querySelector("#editor"),
  form: document.querySelector("#recipe-form"),
  sourcePhoto: document.querySelector("#source-photo"),
  heroFile: document.querySelector("#hero-file"),
  heroPreview: document.querySelector("#hero-preview"),
  message: document.querySelector("#form-message"),
  oneDriveAuth: document.querySelector("#onedrive-auth"),
  oneDriveWarning: document.querySelector("#onedrive-scope-warning"),
  oneDriveLogin: document.querySelector("#onedrive-login"),
  oneDriveMessage: document.querySelector("#onedrive-login-message"),
  oneDriveLink: document.querySelector("#onedrive-login-link"),
};
let currentJob = null;
let heroUploaded = false;

async function request(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}

function addJobCard(job) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "job-card";
  card.disabled = job.status === "indexed";
  card.addEventListener("click", () => selectJob(job));
  const name = document.createElement("strong");
  name.textContent = job.sourceName;
  const state = document.createElement("span");
  state.textContent = job.status === "ocr-error" ? `OCR needs attention: ${job.ocrError}` : job.status;
  card.append(name, state);
  elements.jobs.append(card);
}

async function loadJobs() {
  const { jobs } = await request("/api/jobs");
  elements.jobs.replaceChildren();
  elements.empty.hidden = jobs.length > 0;
  for (const job of jobs) addJobCard(job);
  return jobs;
}

function fillThemes(themes) {
  const select = elements.form.elements.theme;
  select.replaceChildren(new Option("Choose a theme", ""));
  for (const [code, name] of Object.entries(themes).sort(([left], [right]) => Number(left) - Number(right))) {
    select.add(new Option(`${String(code).padStart(2, "0")} · ${name}`, String(code)));
  }
}

async function initialize() {
  const status = await request("/api/status");
  fillThemes(status.themes);
  elements.status.textContent =
    `Watching ${status.inbox}. PDFs are written to ${status.pdfOutput}. Tesseract: ${status.tesseract} (${status.ocrLanguage}).${status.inboxError ? ` Inbox error: ${status.inboxError}` : ""}`;
  if (status.oneDrive.configured) {
    elements.oneDriveAuth.hidden = false;
    elements.oneDriveWarning.textContent = status.oneDrive.linkScope === "anonymous"
      ? "Anyone with the generated OneDrive link can view the PDF. Enable this only if that matches your sharing policy."
      : status.oneDrive.linkScope === "private"
        ? `Generated PDFs require an account with access to the private OneDrive file. Destination folder: ${status.oneDrive.folder || "OneDrive root"}.`
        : `Generated links are limited to the OneDrive organization. Destination folder: ${status.oneDrive.folder || "OneDrive root"}.`;
  }
  await loadJobs();
}

async function pollOneDriveLogin() {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const state = await request("/api/onedrive/login");
    if (state.status === "authorized") {
      elements.oneDriveMessage.textContent = "OneDrive connected for this session.";
      return;
    }
    if (state.status === "error") throw new Error(state.error);
  }
  throw new Error("Microsoft sign-in timed out. Start it again.");
}

elements.oneDriveLogin.addEventListener("click", async () => {
  elements.oneDriveLogin.disabled = true;
  elements.oneDriveMessage.textContent = "Starting secure Microsoft device sign-in…";
  try {
    const state = await request("/api/onedrive/login", { method: "POST" });
    elements.oneDriveLink.href = state.verificationUri;
    elements.oneDriveLink.hidden = false;
    elements.oneDriveMessage.textContent = `Enter code ${state.userCode} on Microsoft’s sign-in page.`;
    await pollOneDriveLogin();
  } catch (error) {
    elements.oneDriveMessage.textContent = error.message;
  } finally {
    elements.oneDriveLogin.disabled = false;
  }
});

async function selectJob(job) {
  currentJob = job;
  heroUploaded = Boolean(job.heroImage);
  elements.form.reset();
  elements.editor.hidden = false;
  const draft = job.reviewedDraft || job;
  for (const field of [
    "title", "source", "sourceUrl", "sourceStatus", "sourceCheckNotes", "imageCredit", "description",
    "servings", "preparationTime", "totalTime", "diet", "tips", "ocrText", "pdfUrl", "keywords",
  ]) {
    if (draft[field] !== undefined) elements.form.elements[field].value = draft[field];
  }
  elements.form.elements.ingredients.value = Array.isArray(draft.ingredients) ? draft.ingredients.join("\n") : "";
  elements.form.elements.instructions.value = Array.isArray(draft.instructions) ? draft.instructions.join("\n") : "";
  elements.form.elements.theme.value = draft.theme ? String(draft.theme) : "";
  elements.form.elements.sourceAcknowledged.checked = draft.sourceAcknowledged === true;
  elements.form.elements.useSourceAsHero.checked = draft.useSourceAsHero === true;
  elements.form.elements.heroPhotoApproved.checked = draft.heroPhotoApproved === true;
  elements.form.elements.noHeroPhotoConfirmed.checked = draft.noHeroPhotoConfirmed === true;
  elements.form.elements.keywordsReviewed.checked = draft.keywordsReviewed === true;
  elements.sourcePhoto.src = `/api/jobs/${job.id}/source`;
  elements.heroPreview.hidden = true;
  if (job.heroImage) {
    elements.heroPreview.src = `/api/jobs/${job.id}/hero`;
    elements.heroPreview.hidden = false;
  }
  elements.message.textContent = job.ocrError || "";
  elements.editor.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function uploadHero(file) {
  if (!currentJob || !file) return;
  if (file.size > 15 * 1024 * 1024) throw new Error("Featured photo exceeds 15 MB.");
  const base64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the selected photo."));
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
  const extension = `.${file.name.split(".").pop().toLowerCase()}`;
  await request(`/api/jobs/${currentJob.id}/hero`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ extension, imageBase64: base64 }),
  });
  elements.heroPreview.src = `/api/jobs/${currentJob.id}/hero?updated=${Date.now()}`;
  elements.heroPreview.hidden = false;
  heroUploaded = true;
}

function readForm() {
  const form = elements.form;
  return {
    title: form.elements.title.value.trim(),
    theme: form.elements.theme.value,
    source: form.elements.source.value.trim(),
    sourceUrl: form.elements.sourceUrl.value.trim(),
    sourceStatus: form.elements.sourceStatus.value,
    sourceCheckNotes: form.elements.sourceCheckNotes.value.trim(),
    imageCredit: form.elements.imageCredit.value.trim(),
    description: form.elements.description.value.trim(),
    servings: form.elements.servings.value.trim(),
    preparationTime: form.elements.preparationTime.value.trim(),
    totalTime: form.elements.totalTime.value.trim(),
    diet: form.elements.diet.value.trim(),
    ingredients: form.elements.ingredients.value,
    instructions: form.elements.instructions.value,
    tips: form.elements.tips.value.trim(),
    ocrText: form.elements.ocrText.value.trim(),
    keywords: form.elements.keywords.value.trim(),
    keywordsReviewed: form.elements.keywordsReviewed.checked,
    useSourceAsHero: form.elements.useSourceAsHero.checked,
    heroPhotoApproved: form.elements.heroPhotoApproved.checked,
    noHeroPhotoConfirmed: form.elements.noHeroPhotoConfirmed.checked,
    sourceAcknowledged: form.elements.sourceAcknowledged.checked,
    pdfUrl: form.elements.pdfUrl.value.trim(),
  };
}

elements.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentJob) return;
  elements.message.textContent = "Generating and validating the PDF…";
  try {
    if (elements.heroFile.files[0] && !heroUploaded) await uploadHero(elements.heroFile.files[0]);
    const result = await request(`/api/jobs/${currentJob.id}/finalize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(readForm()),
    });
    if (result.keywords) elements.form.elements.keywords.value = result.keywords;
    elements.message.textContent = `${result.message} ${result.pdfPath}${result.pullRequestUrl ? ` · ${result.pullRequestUrl}` : ""}`;
    if (result.status === "indexed") {
      await loadJobs();
      elements.editor.hidden = true;
      currentJob = null;
    }
  } catch (error) {
    elements.message.textContent = error.message;
  }
});

elements.heroFile.addEventListener("change", async () => {
  heroUploaded = false;
  if (!elements.heroFile.files[0]) return;
  try {
    elements.form.elements.useSourceAsHero.checked = false;
    elements.form.elements.noHeroPhotoConfirmed.checked = false;
    await uploadHero(elements.heroFile.files[0]);
  } catch (error) {
    elements.message.textContent = error.message;
  }
});

elements.form.elements.useSourceAsHero.addEventListener("change", () => {
  if (elements.form.elements.useSourceAsHero.checked) {
    elements.form.elements.noHeroPhotoConfirmed.checked = false;
  }
});
elements.form.elements.noHeroPhotoConfirmed.addEventListener("change", () => {
  if (elements.form.elements.noHeroPhotoConfirmed.checked) {
    elements.form.elements.useSourceAsHero.checked = false;
    elements.form.elements.heroPhotoApproved.checked = false;
  }
});
document.querySelector("#refresh").addEventListener("click", () => {
  loadJobs().catch((error) => { elements.status.textContent = error.message; });
});
initialize().catch((error) => { elements.status.textContent = error.message; });
setInterval(() => loadJobs().catch((error) => { elements.status.textContent = error.message; }), 5000);
