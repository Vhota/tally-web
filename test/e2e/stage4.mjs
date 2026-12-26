/**
 * Publishes a tally in a real browser and follows it as a visitor without an account: live totals, areas,
 * a station with its photo and correction, downloads, a report, and the widget inside another website.
 * Run it like stage1.mjs.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { base, browser, button, call, drawForm, enter, id, person, photo, problems, register, RIGHT, shot } from "./lib.mjs";

let site;
try {
  const owner = await person({ width: 1100, height: 900 });
  const collector = await person({ width: 390, height: 800 });
  const checker = await person({ width: 1100, height: 900 });
  const visitor = await person({ width: 360, height: 740 });
  for (const [page, name, shown] of [[owner, "boss4", "Thandi M"], [checker, "check4", "Lindiwe D"], [collector, "field4", "Sipho K"]]) {
    await page.goto(base);
    await button(page, "Create an account").click();
    await register(page, `${name}-${id}`, shown);
    await page.getByRole("heading", { name: "Start a team, or join one" }).waitFor();
  }
  const { team } = await call(owner, "POST", "/teams", { name: "Open Count Network" });
  for (const [page, role] of [[checker, "checker"], [collector, "collector"]]) {
    const { token } = await call(owner, "POST", `/teams/${team.id}/invitations`, { role });
    await call(page, "POST", "/invitations/accept", { token });
  }
  const { tally } = await call(owner, "POST", `/teams/${team.id}/tallies`, { name: "2027 general election", country: "ZA", electionDate: "2027-05-12", levels: ["Province", "Station"] });
  const stations = [["North", "Hill School"], ["North", "River Hall"], ["South", "Market Hall"]].map(([area, name], i) => ({ row: i + 2, areas: [area], code: `0102${i}`, name, registeredVoters: 500 }));
  await call(owner, "POST", `/tallies/${tally.id}/stations/import`, { levels: ["Province", "Station"], stations });
  for (const name of ["President", "Governor"]) {
    await call(owner, "POST", `/tallies/${tally.id}/contests`, { name, areaId: null, candidates: [{ name: "Ama Mensah", party: "Unity Party" }, { name: "John Banda", party: null }] });
  }
  const { user } = await call(collector, "GET", "/me");
  for (const area of (await call(owner, "GET", `/tallies/${tally.id}/areas`)).areas) await call(owner, "POST", `/tallies/${tally.id}/assignments`, { userId: user.id, areaId: area.id });
  await call(owner, "POST", `/tallies/${tally.id}/status`, { from: "setup", to: "open" });

  const send = async (station, figures) => {
    await collector.goto(`${base}/tallies/${tally.id}`);
    await collector.getByRole("link", { name: new RegExp(station) }).click();
    await collector.getByRole("link", { name: /(Add the result|Send again): President/ }).click();
    await collector.getByLabel("Take a photo").setInputFiles(photo(await drawForm(collector, { title: station.toUpperCase() })));
    await collector.getByAltText("Photo 1 of the form").waitFor();
    await enter(collector, figures);
    await button(collector, "Save and send").click();
    await collector.getByText("Sent", { exact: true }).waitFor();
    const { submissions } = await call(owner, "GET", `/tallies/${tally.id}/submissions?limit=1`);
    const { submission } = await call(owner, "GET", `/tallies/${tally.id}/submissions/${submissions[0].id}`);
    return submission;
  };
  const decide = (submission, body, by = owner) => call(by, "POST", `/tallies/${tally.id}/submissions/${submission.id}/decisions`, { version: submission.version, comparedByEye: true, ...body });
  await decide(await send("Hill School", RIGHT), { action: "confirm", photosPublic: true });

  // Private until the owner says otherwise.
  const page = `${base}/results/${tally.id}`;
  await visitor.goto(page);
  await visitor.getByRole("heading", { name: "No public results here" }).waitFor();
  await owner.goto(`${base}/tallies/${tally.id}`);
  await button(owner, "Publish the results").click();
  assert.ok(await button(owner, "Publish").isDisabled());
  await owner.getByLabel("I have checked that our team may publish these results").check();
  await shot(owner, "40-publish");
  await button(owner, "Publish").click();
  await owner.getByRole("heading", { name: "The results are public" }).waitFor();
  await shot(owner, "41-published");

  // The visitor's page finds out by itself.
  await visitor.getByText("Unofficial count by Open Count Network.").waitFor();
  await visitor.getByText("1 of 3 stations verified").waitFor();
  await shot(visitor, "42-public-phone");

  // A corrected result reaches the page within 10 seconds, without a reload.
  const river = await send("River Hall", { ...RIGHT, "Ama Mensah": "170", "Total valid votes": "250", "Total votes cast": "254" });
  const [ama, john] = river.votes.map((row) => row.candidateId);
  await decide(river, { action: "correct", reason: "A 2 was typed as a 7", votes: { [ama]: 120, [john]: 80 }, valid: 200, rejected: 4, cast: 204 }, checker);
  const { submission: corrected } = await call(owner, "GET", `/tallies/${tally.id}/submissions/${river.id}`);
  await decide(corrected, { action: "confirm", photosPublic: true });
  const started = Date.now();
  await visitor.getByText("2 of 3 stations verified").waitFor({ timeout: 10_000 });
  console.log(`A verified result was public after ${((Date.now() - started) / 1000).toFixed(1)} seconds.`);
  await visitor.setViewportSize({ width: 1100, height: 900 });
  await shot(visitor, "43-public");

  await visitor.getByRole("link", { name: "North" }).click();
  await visitor.getByRole("heading", { name: "President, North" }).waitFor();
  await visitor.getByText("2 of 2 stations verified").waitFor();
  await visitor.locator(".list").first().getByRole("link", { name: /River Hall/ }).click();
  await visitor.getByText("Ama Mensah: 170 became 120").waitFor();
  await visitor.getByText("Reason: A 2 was typed as a 7").waitFor();
  assert.ok(await visitor.getByAltText(/Photo 1 of the form/).evaluate(async (image) => { await image.decode(); return image.naturalWidth > 0; }));
  assert.equal(await visitor.getByText("Sipho").count(), 0);
  await shot(visitor, "44-public-station");
  await visitor.getByRole("link", { name: "South Africa" }).click();
  await visitor.getByLabel("Find a station by its code").fill("01022");
  await button(visitor, "Find").click();
  await visitor.getByText("Market Hall").first().waitFor();
  const [file] = await Promise.all([visitor.waitForEvent("download"), visitor.getByRole("link", { name: "Download CSV" }).click()]);
  assert.equal(file.suggestedFilename(), "2027-general-election-President.csv");
  await visitor.getByLabel("Contest").selectOption({ label: "Governor" });
  await visitor.getByText("0 of 3 stations verified").waitFor();
  await button(visitor, "Report this page").click();
  await visitor.getByLabel("What is wrong?").fill("This count looks invented to me");
  await button(visitor, "Send").click();
  await visitor.getByRole("heading", { name: "Thank you" }).waitFor();
  await button(visitor, "Done").click();

  // Another website can show the widget, but not the rest of the app.
  site = createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(`<h1>Daily News</h1><iframe id="widget" src="${base}/embed/${tally.id}" width="100%" height="420"></iframe><iframe id="app" src="${base}/results/${tally.id}"></iframe>`);
  }).listen(4180);
  await visitor.goto("http://127.0.0.1:4180/");
  await visitor.frameLocator("#widget").getByText("2 of 3 stations verified").waitFor();
  assert.equal(await visitor.frameLocator("#app").getByText("Unofficial").count(), 0);
  await shot(visitor, "45-widget");
  assert.ok(problems.some((problem) => /frame-ancestors/.test(problem)), "The app must refuse to be framed");
  assert.deepEqual(problems.filter((problem) => !/frame-ancestors/.test(problem)), []);

  await visitor.goto(page);
  await visitor.getByText("2 of 3 stations verified").waitFor();

  // A second report of the same form says something else. The checker sees both, and the public page says that it is not settled.
  const second = await send("Hill School", { ...RIGHT, "Ama Mensah": "130", "Total valid votes": "210", "Total votes cast": "214" });
  await checker.goto(`${base}/tallies/${tally.id}/results/${second.id}`);
  await checker.getByText("Ama Mensah: 130 here, 120 there").waitFor();
  await shot(checker, "46-two-reports");
  await button(checker, "Send to a manager").click();
  await checker.getByLabel("What is wrong?").fill("The two reports differ");
  await button(checker, "Send").click();
  await visitor.getByText("1 station in these totals is not finished.").waitFor();
  await visitor.getByText("1 of 3 stations verified").waitFor();
  await shot(visitor, "47-unfinished");
  await button(owner, "Make private").click();
  await owner.getByRole("heading", { name: "The results are private" }).waitFor();
  await visitor.getByRole("heading", { name: "No public results here" }).waitFor();
  console.log("Stage 4 works from start to finish.");
} catch (error) {
  if (process.env.SHOTS) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    for (const [i, page] of pages.entries()) await page.screenshot({ path: `${process.env.SHOTS}/failed-stage4-${i}.png`, fullPage: true }).catch(() => {});
  }
  console.error(problems.join("\n"));
  throw error;
} finally {
  site?.close();
  await browser.close();
}
