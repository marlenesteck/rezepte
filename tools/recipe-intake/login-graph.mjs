import { spawn } from "node:child_process";
import { platform } from "node:os";
import { OneDriveClient } from "./onedrive.mjs";

async function openBrowser(url) {
  if (platform() === "win32") {
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    return;
  }
  if (platform() === "darwin") {
    spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
}

const clientId = process.env.REZEPTE_GRAPH_CLIENT_ID || "";
if (!clientId) {
  console.error("FEHLER: REZEPTE_GRAPH_CLIENT_ID fehlt.");
  process.exitCode = 1;
} else {
  const client = new OneDriveClient({
    clientId,
    folder: process.env.REZEPTE_ONEDRIVE_FOLDER || "",
    linkScope: "private",
    tokenPath: process.env.REZEPTE_GRAPH_TOKEN_PATH || "",
  });
  console.log("Warte auf Microsoft-Anmeldung (bis der Gerätecode abläuft) …");
  try {
    const result = await client.loginAndStore({
      openBrowser,
      log: (message) => console.log(message),
    });
    console.log(`Anmeldung gespeichert: ${result.tokenPath}`);
    console.log("Der Rezept-Import kann den OneDrive-Link künftig automatisch setzen.");
  } catch (error) {
    console.error(`FEHLER: ${error.message}`);
    process.exitCode = 1;
  }
}
