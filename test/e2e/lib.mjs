/** What the walkthroughs share. */
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { chromium } from "playwright-core";

export const base = process.env.BASE ?? "http://localhost:4173";
const shots = process.env.SHOTS;
export const id = Date.now().toString(36);
export const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/opt/pw-browsers/chromium", args: ["--no-sandbox"] });

export const problems = [];
/** Notes everything the browser complains about, so that a walkthrough can end with none. */
export async function openPage(context) {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("console", (message) => {
    // The browser logs every 4xx answer, and some of those are expected here.
    if (message.type() === "error" && !/Failed to load resource/.test(message.text())) problems.push(message.text());
  });
  return page;
}
export const person = async (viewport) => openPage(await browser.newContext({ viewport, reducedMotion: "reduce" }));
export const shot = async (page, name) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 0, `${name} scrolls sideways by ${overflow}px`);
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
};
export const button = (page, name) => page.getByRole("button", { name, exact: true });
export const register = async (page, username, displayName) => {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Name your team will see").fill(displayName);
  await page.getByLabel("Password").fill(`a long passphrase ${id}`);
  await button(page, "Create an account").click();
  await page.getByRole("heading", { name: "Save your recovery code" }).waitFor();
  assert.ok(await button(page, "Continue").isDisabled());
  await page.getByLabel("I have saved the code").check();
  await button(page, "Continue").click();
};

export const sheet = (rows) => {
  const cell = (value, column, row) => {
    const at = `${String.fromCharCode(65 + column)}${row}`;
    return typeof value === "number" ? `<c r="${at}"${column === 3 ? ' s="1"' : ""}><v>${value}</v></c>` : value === "" ? "" : `<c r="${at}" t="inlineStr"><is><t>${value}</t></is></c>`;
  };
  // Station codes are stored as plain numbers with a 00000 format, the way Excel keeps leading zeros.
  const xml = rows.map((cells, i) => `<row r="${i + 1}">${cells.map((v, c) => cell(v, c, i + 1)).join("")}</row>`).join("");
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  return Buffer.from(
    zipSync({
      "xl/workbook.xml": strToU8(`<workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>`),
      "xl/_rels/workbook.xml.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
      "xl/styles.xml": strToU8(`<styleSheet ${ns}><numFmts><numFmt numFmtId="164" formatCode="00000"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`),
      "xl/worksheets/sheet1.xml": strToU8(`<worksheet ${ns}><sheetData>${xml}</sheetData></worksheet>`),
    }),
  );
};

/** Draws a results form, so that the checks for blur and darkness have something real to judge. */
export const drawForm = async (page, { blur = 0, dark = false, title = "RESULTS FORM" } = {}) =>
  Buffer.from(
    await page.evaluate(([blur, dark, title]) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1500;
      canvas.height = 2000;
      const pen = canvas.getContext("2d");
      pen.fillStyle = dark ? "#222" : "#f4f1ea";
      pen.fillRect(0, 0, 1500, 2000);
      pen.filter = blur ? `blur(${blur}px)` : "none";
      pen.fillStyle = dark ? "#444" : "#111";
      pen.font = "64px sans-serif";
      [title, "Polling station 01020", "Ama Mensah ........ 120", "John Banda ........ 80", "Valid ........ 200", "Rejected ........ 4", "Cast ........ 204"].forEach((line, i) => {
        pen.fillText(line, 120, 200 + i * 220);
        pen.strokeRect(100, 120 + i * 220, 1300, 120);
      });
      return canvas.toDataURL("image/jpeg", 0.92).split(",")[1];
    }, [blur, dark, title]),
    "base64",
  );
export const photo = (buffer, name = "form.jpg") => ({ name, mimeType: "image/jpeg", buffer });
export const enter = async (page, figures) => {
  for (const [label, value] of Object.entries(figures)) await page.getByLabel(label, { exact: true }).fill(value);
};
export const RIGHT = { "Ama Mensah": "120", "John Banda": "80", "Total valid votes": "200", "Rejected or spoilt votes": "4", "Total votes cast": "204" };

/** Prepares a team without going through the screens, which the other walkthroughs do. */
export const call = (page, method, path, body) =>
  page.evaluate(async ([method, path, body]) => {
    const response = await fetch(`/api${path}`, { method, headers: { "X-Vhota": "1", "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    if (!response.ok) throw new Error(`${path}: ${await response.text()}`);
    return response.status === 204 ? undefined : response.json();
  }, [method, path, body]);
