/**
 * Collects results in a real browser: a practice round, then the real count, with no connection and a phone
 * that is restarted before it can send. Run it like stage1.mjs.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { base, browser, button, id, openPage, person, problems, register, shot } from "./lib.mjs";

const profile = await mkdtemp(path.join(tmpdir(), "vhota-phone-"));
/** A phone keeps its storage when it is switched off and on. */
const startPhone = async (offline = false) => {
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME ?? "/opt/pw-browsers/chromium", args: ["--no-sandbox"], viewport: { width: 360, height: 740 }, reducedMotion: "reduce",
    geolocation: { latitude: -26.001, longitude: 28 }, permissions: ["geolocation"],
  });
  await context.setOffline(offline);
  return { context, page: await openPage(context) };
};

/** Draws a results form, so that the checks for blur and darkness have something real to judge. */
const drawForm = async (page, { blur = 0, dark = false, title = "RESULTS FORM" } = {}) =>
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
const photo = (buffer, name = "form.jpg") => ({ name, mimeType: "image/jpeg", buffer });
const enter = async (page, figures) => {
  for (const [label, value] of Object.entries(figures)) await page.getByLabel(label, { exact: true }).fill(value);
};
const RIGHT = { "Ama Mensah": "120", "John Banda": "80", "Total valid votes": "200", "Rejected or spoilt votes": "4", "Total votes cast": "204" };

let phone;
try {
  const owner = await person({ width: 1100, height: 900 });
  await owner.goto(base);
  await button(owner, "Create an account").click();
  await register(owner, `boss-${id}`, "Thandi M");
  await button(owner, "Create a team").click();
  await owner.getByLabel("Team name").fill("Open Count Network");
  await button(owner, "Create team").click();
  await owner.getByRole("link", { name: "New tally" }).click();
  await owner.getByLabel("Name", { exact: true }).fill("2027 general election");
  await owner.getByLabel("Country").selectOption("ZA");
  await owner.getByLabel("Election day").fill("2027-05-12");
  await button(owner, "Create tally").click();
  await owner.getByRole("link", { name: /Add the polling stations/ }).click();
  const rows = ["Province;District;Ward;Station code;Station name;Registered voters;Latitude;Longitude;Streams", "North;Alpha;Ward 1;01020;Hill School;500;-26;28;1", "North;Alpha;Ward 1;01021;River Hall;600;-26.5;28;2"];
  await owner.getByLabel("Spreadsheet").setInputFiles({ name: "stations.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
  await button(owner, "Check the list").click();
  await button(owner, "Save the stations").click();
  await owner.getByRole("heading", { name: "2 stations" }).waitFor();
  await owner.getByRole("link", { name: "Contests" }).click();
  await button(owner, "Add a contest").click();
  await owner.getByLabel("Name", { exact: true }).fill("President");
  await owner.getByLabel("Candidate 1 name").fill("Ama Mensah");
  await owner.getByLabel("Candidate 1 party").fill("Unity Party");
  await owner.getByLabel("Candidate 2 name").fill("John Banda");
  await button(owner, "Save contest").click();
  await owner.getByText("Unity Party").waitFor();
  const team = await owner.getByRole("link", { name: "Back to the team" }).getAttribute("href");
  const tally = new URL(owner.url()).pathname.split("/").slice(0, 3).join("/");
  await owner.goto(`${base}${team}/people`);
  await button(owner, "Invite people").click();
  await button(owner, "Create link").click();
  const link = await owner.getByLabel("Invitation link").inputValue();

  phone = await startPhone();
  let { page } = phone;
  await page.goto(link);
  await register(page, `hand-${id}`, "Sipho K");
  await button(page, "Join team").click();
  await page.getByRole("heading", { name: "Open Count Network" }).waitFor();
  await owner.goto(`${base}${tally}/collectors`);
  await button(owner, "Assign stations to Sipho K").click();
  await owner.getByLabel("Province").selectOption({ label: "North (2)" });
  await button(owner, "Assign all of North (2)").click();
  await owner.getByRole("heading", { name: "Sipho K: 2 stations" }).waitFor();

  await page.getByRole("link", { name: "Tallies" }).click();
  await page.goto(`${base}${tally}`);
  await page.getByText("Collecting has not started").waitFor();
  await owner.goto(`${base}${tally}`);
  await shot(owner, "21-setup");
  await button(owner, "Start a practice round").click();
  await owner.getByRole("heading", { name: "Practice round" }).waitFor();

  // A practice result, with a poor photo first and figures that do not add up.
  await page.reload();
  await page.getByText("This is a practice round").waitFor();
  await shot(page, "22-phone-stations");
  await page.getByRole("link", { name: /Hill School/ }).click();
  await shot(page, "23-phone-station");
  await page.getByRole("link", { name: "Add the result: President" }).click();
  await page.getByLabel("Take a photo").setInputFiles(photo(await drawForm(page, { dark: true })));
  await page.getByText("The photo looks dark").waitFor();
  await button(page, "Remove photo 1").click();
  await page.getByLabel("Take a photo").setInputFiles(photo(await drawForm(page, { blur: 14 })));
  await page.getByText("The photo looks blurred").waitFor();
  await shot(page, "24-phone-blurred");
  await button(page, "Remove photo 1").click();
  await page.getByLabel("Take a photo").setInputFiles(photo(await drawForm(page)));
  await page.getByAltText("Photo 1 of the form").waitFor();
  assert.equal(await page.getByText("The photo looks").count(), 0);
  await enter(page, { ...RIGHT, "John Banda": "" });
  await button(page, "Save and send").click();
  await page.getByText("Enter the votes for John Banda").waitFor();
  await enter(page, { "John Banda": "90" });
  await page.getByLabel(/Send how far I am/).check();
  await button(page, "Save and send").click();
  await page.getByText("do not add up to the total valid votes").waitFor();
  await shot(page, "25-phone-capture");
  await button(page, "The form shows this, save it").click();
  await page.getByText("Sent", { exact: true }).waitFor();
  await page.getByText("not sent yet").waitFor({ state: "detached" });

  await owner.getByRole("link", { name: "Results" }).click();
  await owner.getByRole("heading", { name: "1 of 2 stations reported" }).waitFor();
  await owner.getByRole("link", { name: /Hill School/ }).click();
  await owner.getByText("111 metres from the station").waitFor();
  assert.ok(await owner.getByAltText(/Photo 1 of the form/).evaluate((image) => image.decode().then(() => image.naturalWidth > 1000)));
  await shot(owner, "26-result");

  // Without a connection the phone cannot know whether practice is over, so the collector has to say.
  await phone.context.setOffline(true);
  await page.getByRole("link", { name: "Your stations" }).click();
  await page.getByRole("link", { name: /River Hall/ }).click();
  await page.getByRole("link", { name: "Add the result: President, stream 1" }).click();
  await page.getByLabel("Take a photo").setInputFiles(photo(await drawForm(page, { title: "PRACTICE" })));
  await page.getByAltText("Photo 1 of the form").waitFor();
  await enter(page, RIGHT);
  await button(page, "Save and send").click();
  await page.getByText("Say whether this is a real result or practice").waitFor();
  // The phone's Back button asks before it throws the result away.
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.goBack();
  assert.equal(await page.getByLabel("Ama Mensah", { exact: true }).inputValue(), "120");
  await page.getByLabel("No, it is practice").check();
  await button(page, "Save and send").click();
  await page.getByRole("heading", { name: "1 result not sent yet" }).waitFor();

  await owner.goto(`${base}${tally}`);
  await button(owner, "Open for real results").click();
  await shot(owner, "27-open");
  await owner.getByRole("dialog").getByRole("button", { name: "Open for real results" }).click();
  await owner.getByRole("heading", { name: "Open for results" }).waitFor();
  await owner.getByRole("link", { name: "Results" }).click();
  await owner.getByText("No results yet").waitFor();

  // The late practice result is refused, and practice results no longer count as sent, without a reload.
  await phone.context.setOffline(false);
  await page.getByText("the practice round is over, so it was not counted").waitFor();
  await button(page, "Delete").click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.getByRole("link", { name: "Your stations" }).click();
  await page.getByRole("link", { name: /Hill School.*To do/ }).waitFor();

  // Election night: the phone has no connection, and is switched off and on before it gets one.
  await page.goto(`${base}${tally}`);
  await page.getByRole("heading", { name: "2 stations" }).waitFor();
  await page.evaluate(async () => {
    const { active } = await navigator.serviceWorker.ready;
    for (let i = 0; i < 50 && !(active.state === "activated" && (await caches.match("/"))); i++) await new Promise((r) => setTimeout(r, 100));
  });
  await phone.context.setOffline(true);
  await page.reload();
  await page.getByRole("link", { name: /River Hall/ }).click();
  await page.getByRole("link", { name: "Add the result: President, stream 2" }).click();
  await page.getByLabel("Take a photo").setInputFiles(photo(await drawForm(page, { title: "RIVER HALL" })));
  await page.getByAltText("Photo 1 of the form").waitFor();
  await enter(page, RIGHT);
  await button(page, "Save and send").click();
  await page.getByRole("heading", { name: "1 result not sent yet" }).waitFor();
  await button(page, "The station did not open").click();
  await button(page, "Send the report").click();
  await page.getByRole("heading", { name: "2 results not sent yet" }).waitFor();
  await shot(page, "28-phone-waiting");
  // Nothing readable is left on the phone.
  const kept = await page.evaluate(async () => {
    const db = await new Promise((resolve) => (indexedDB.open("vhota").onsuccess = (event) => resolve(event.target.result)));
    const items = await new Promise((resolve) => (db.transaction("outbox").objectStore("outbox").getAll().onsuccess = (event) => resolve(event.target.result)));
    return items.map((item) => ({ keys: Object.keys(item).sort(), text: new TextDecoder("latin1").decode(item.sealed), photo: item.photos[0] && [...item.photos[0].sealed.slice(0, 2)] }));
  });
  for (const item of kept) {
    assert.ok(!/votes|cast|note/.test(item.text));
    assert.deepEqual(item.keys, ["contestId", "contestName", "id", "kind", "photos", "round", "savedAt", "sealed", "stationId", "stationName", "stream", "tallyId", "userId"]);
    assert.notDeepEqual(item.photo, [0xff, 0xd8]);
  }

  await phone.context.close();
  phone = await startPhone(true);
  ({ page } = phone);
  await page.goto(`${base}${tally}`);
  await page.getByRole("heading", { name: "2 results not sent yet" }).waitFor();
  await page.getByRole("link", { name: /River Hall/ }).waitFor();
  await phone.context.setOffline(false);
  await page.getByText("not sent yet").first().waitFor({ state: "detached" });
  await owner.getByRole("button", { name: "Refresh" }).click();
  await owner.getByRole("heading", { name: "1 of 2 stations reported" }).waitFor();
  assert.equal(await owner.locator(".list > li").count(), 2);
  await shot(owner, "29-results");

  // A public network that answers with its own page must not stop the app, or replace what is saved.
  const portal = (route) => route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Sign in to the Wi-Fi</h1>" });
  await page.route("**/api/**", portal);
  await page.reload();
  await page.getByRole("link", { name: /Hill School/ }).click();
  await button(page, "Access was refused").click();
  await button(page, "Send the report").click();
  await page.getByRole("heading", { name: "1 result not sent yet" }).waitFor();
  await page.unroute("**/api/**", portal);

  // The session ends while the collector is typing. They can still save, and are asked to sign in afterwards.
  await page.getByRole("link", { name: "Add the result: President" }).or(page.getByRole("link", { name: "Send again: President" })).click();
  await page.getByLabel("Take a photo").setInputFiles(photo(await drawForm(page, { title: "HILL SCHOOL" })));
  await page.getByAltText("Photo 1 of the form").waitFor();
  await enter(page, RIGHT);
  const ended = (route) => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: { code: "unauthenticated", message: "Sign in to continue." } }) });
  await page.route("**/api/**", ended);
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await page.waitForTimeout(500);
  assert.equal(await page.getByLabel("Ama Mensah", { exact: true }).inputValue(), "120");
  await button(page, "Save and send").click();
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
  await page.getByText("2 results are waiting on this phone").waitFor();
  await page.unroute("**/api/**", ended);
  await page.reload();
  await page.getByText("Sent", { exact: true }).waitFor();
  await page.getByText("not sent yet").first().waitFor({ state: "detached" });
  await owner.getByRole("button", { name: "Refresh" }).click();
  await owner.getByRole("heading", { name: "2 of 2 stations reported" }).waitFor();
  assert.equal(await owner.locator(".list > li").count(), 4);

  // The owner cuts off a lost phone.
  await owner.goto(`${base}${team}/people`);
  await button(owner, "Sign out Sipho K").click();
  await owner.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
  await owner.getByRole("dialog").waitFor({ state: "detached" });
  await page.goto(`${base}${tally}`);
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
  await page.waitForTimeout(300);
  const left = await page.evaluate(async () => {
    const db = await new Promise((resolve) => (indexedDB.open("vhota").onsuccess = (event) => resolve(event.target.result)));
    return new Promise((resolve) => (db.transaction("pages").objectStore("pages").count().onsuccess = (event) => resolve(event.target.result)));
  });
  assert.equal(left, 0);
  assert.deepEqual(problems, []);
  console.log("Stage 2 works from start to finish.");
} catch (error) {
  if (process.env.SHOTS) {
    const pages = [...browser.contexts(), ...(phone ? [phone.context] : [])].flatMap((context) => context.pages());
    for (const [i, page] of pages.entries()) await page.screenshot({ path: `${process.env.SHOTS}/failed-${i}.png`, fullPage: true }).catch(() => {});
  }
  console.error(problems.join("\n"));
  throw error;
} finally {
  await phone?.context.close().catch(() => {});
  await browser.close();
  await rm(profile, { recursive: true, force: true });
}
