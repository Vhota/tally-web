/**
 * Walks through stage 1 in a real browser the way a new team would: an owner sets up a tally from a
 * spreadsheet, invites a collector on a phone, and assigns stations. Start the app with `npm run preview`,
 * then run `npm run test:e2e`. Screenshots go to SHOTS when it is set.
 */
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { chromium } from "playwright-core";

const base = process.env.BASE ?? "http://localhost:4173";
const shots = process.env.SHOTS;
const id = Date.now().toString(36);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/opt/pw-browsers/chromium", args: ["--no-sandbox"] });

const problems = [];
async function person(viewport) {
  const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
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
const shot = async (page, name) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 0, `${name} scrolls sideways by ${overflow}px`);
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const register = async (page, username, displayName) => {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Name your team will see").fill(displayName);
  await page.getByLabel("Password").fill(`a long passphrase ${id}`);
  await button(page, "Create an account").click();
  await page.getByRole("heading", { name: "Save your recovery code" }).waitFor();
  assert.ok(await button(page, "Continue").isDisabled());
  await page.getByLabel("I have saved the code").check();
  await button(page, "Continue").click();
};

const sheet = (rows) => {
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
const headings = ["Province", "District", "Ward", "Station code", "Station name", "Registered voters"];
const stations = Array.from({ length: 120 }, (_, i) => [
  i < 60 ? "North" : "South", `District ${1 + Math.floor(i / 20)}`, `Ward ${1 + (i % 10)}`, 1000 + i, `Primary School ${i + 1}`, 400 + i,
]);

try {
  const owner = await person({ width: 1100, height: 800 });
  await owner.goto(base);
  await shot(owner, "01-sign-in");
  await button(owner, "Create an account").click();
  await register(owner, `owner-${id}`, "Thandi M");
  await button(owner, "Create a team").click();
  await owner.getByLabel("Team name").fill("Open Count Network");
  await button(owner, "Create team").click();
  await owner.getByRole("link", { name: "New tally" }).click();
  await owner.getByLabel("Name", { exact: true }).fill("2027 practice election");
  await owner.getByLabel("Country").selectOption("ZA");
  await owner.getByLabel("Election day").fill("2027-05-12");
  await owner.getByText("No team has shared").waitFor({ timeout: 3000 }).catch(() => {});
  await shot(owner, "02-new-tally");
  await button(owner, "Create tally").click();
  await owner.getByRole("link", { name: /Add the polling stations/ }).click();

  // A spreadsheet with a repeated code and a missing ward is refused, naming the rows people see.
  const broken = stations.map((row) => [...row]);
  broken[4][3] = "1000";
  broken[9][2] = "";
  await owner.getByLabel("Spreadsheet").setInputFiles({ name: "stations.csv", mimeType: "text/csv", buffer: Buffer.from([headings, ...broken].map((r) => r.join(";")).join("\r\n")) });
  await button(owner, "Check the list").click();
  await owner.getByRole("heading", { name: "2 problems to fix" }).waitFor();
  await owner.getByText("Row 6: station code 1000 is already used in row 2.").waitFor();
  await owner.getByText("Row 11: the Ward is missing.").waitFor();
  await shot(owner, "03-import-problems");

  await owner.getByLabel("Spreadsheet").setInputFiles({ name: "stations.xlsx", mimeType: "application/zip", buffer: sheet([headings, ...stations]) });
  await owner.getByText("stations.xlsx: 120 rows").waitFor();
  await button(owner, "Check the list").click();
  await owner.getByText(/^120 stations in \d+ areas\.$/).waitFor();
  await shot(owner, "04-import-ready");
  await button(owner, "Save the stations").click();
  await owner.getByRole("heading", { name: "120 stations" }).waitFor();
  await owner.getByRole("cell", { name: "01000" }).waitFor();
  await button(owner, "Show more").click();
  await owner.getByRole("cell", { name: "01099" }).waitFor();
  await owner.getByLabel("Province").selectOption({ label: "South (60)" });
  await owner.getByRole("cell", { name: "01060" }).waitFor();
  await shot(owner, "05-stations");

  await owner.getByRole("link", { name: "Contests" }).click();
  await button(owner, "Add a contest").click();
  await owner.getByLabel("Name", { exact: true }).fill("President");
  await owner.evaluate(() => navigator.clipboard.writeText("Ama Mensah\tPeace, Unity and Work\r\nJohn Banda"));
  await owner.getByLabel("Candidate 1 name").click();
  await owner.keyboard.press("ControlOrMeta+V");
  assert.equal(await owner.getByLabel("Candidate 2 name").inputValue(), "John Banda");
  await shot(owner, "06-contest");
  await button(owner, "Save contest").click();
  await owner.getByText(", Peace, Unity and Work").waitFor();

  const team = await owner.getByRole("link", { name: "Back to the team" }).getAttribute("href");
  const tally = new URL(owner.url()).pathname.split("/").slice(0, 3).join("/");
  await owner.goto(`${base}${team}/people`);
  await button(owner, "Invite people").click();
  await button(owner, "Create link").click();
  const link = await owner.getByLabel("Invitation link").inputValue();
  assert.match(link, /\/join#[\w-]{40,}$/);
  await owner.getByAltText("QR code for the invitation link").evaluate((image) => image.decode());
  await shot(owner, "07-invite");

  const collector = await person({ width: 360, height: 740 });
  await collector.goto(link);
  await collector.getByText("invited you to join as a collector").waitFor();
  await shot(collector, "08-phone-invited");
  await register(collector, `collector-${id}`, "Sipho K");
  await button(collector, "Join team").click();
  await collector.getByRole("link", { name: /2027 practice election/ }).click();
  await collector.getByText("No stations assigned to you yet").waitFor();

  await owner.goto(`${base}${tally}/collectors`);
  await button(owner, "Assign stations to Sipho K").click();
  await owner.getByLabel("Province").selectOption({ label: "North (60)" });
  await owner.getByLabel("District").selectOption({ label: "District 2 (20)" });
  await button(owner, "Assign all of District 2 (20)").click();
  await owner.getByRole("heading", { name: "Sipho K: 20 stations" }).waitFor();
  // Quick ticks on a slow connection must all be saved.
  await owner.route("**/assignments/remove", async (route) => { await new Promise((r) => setTimeout(r, 400)); await route.continue(); });
  for (const n of [21, 22, 23]) await owner.getByLabel(`Assign Primary School ${n}`, { exact: true }).click();
  await owner.getByLabel("Assign Primary School 23", { exact: true }).click();
  await owner.getByLabel("Assign Primary School 22", { exact: true }).click();
  await owner.getByRole("heading", { name: "Sipho K: 19 stations" }).waitFor();
  await owner.waitForLoadState("networkidle");
  await owner.waitForTimeout(1500);
  assert.ok(!(await owner.getByLabel("Assign Primary School 21", { exact: true }).isChecked()));
  await shot(owner, "09-assign");

  await collector.reload();
  await collector.getByRole("heading", { name: "19 stations" }).waitFor();
  assert.equal(await collector.getByRole("cell", { name: "01020" }).count(), 0);
  await shot(collector, "10-phone-stations");

  await owner.goto(`${base}${tally}`);
  await owner.getByText("101 stations without a collector").waitFor();
  await shot(owner, "11-setup");

  // A shared list can start another tally.
  await owner.goto(`${base}${tally}/stations`);
  await button(owner, "Share the list").click();
  await owner.getByLabel("Where the list came from").fill("Made up for testing");
  await owner.getByLabel("Date of the list").fill("2026-12-01");
  await button(owner, "Share").click();
  await owner.getByRole("heading", { name: "The list is shared" }).waitFor();
  await owner.goto(`${base}${team}/new-tally`);
  await owner.getByLabel("Name", { exact: true }).fill("Copy");
  await owner.getByLabel("Country").selectOption("ZA");
  await owner.getByLabel("Election day").fill("2028-01-02");
  await owner.getByRole("radio", { name: /South Africa polling stations/ }).first().check();
  await shot(owner, "12-template");
  await button(owner, "Create tally").click();
  await owner.getByRole("link", { name: /Add the polling stations.*120 stations/ }).waitFor();

  // Removing someone cuts them off at once.
  await owner.goto(`${base}${team}/people`);
  await button(owner, "Remove Sipho K").click();
  await button(owner, "Remove").click();
  await owner.getByText("Sipho K", { exact: true }).waitFor({ state: "detached" });
  await collector.reload();
  await collector.getByText("This does not exist, or you do not have access to it.").waitFor();

  await owner.getByRole("link", { name: "Thandi M" }).click();
  await button(owner, "Sign out").click();
  await owner.getByRole("heading", { name: "Sign in" }).waitFor();
  assert.deepEqual(problems, []);
  console.log("Stage 1 works from start to finish.");
} catch (error) {
  if (shots) for (const [i, page] of browser.contexts().flatMap((c) => c.pages()).entries()) await page.screenshot({ path: `${shots}/failed-${i}.png`, fullPage: true });
  console.error(problems.join("\n"));
  throw error;
} finally {
  await browser.close();
}
