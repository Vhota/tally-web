/**
 * Checks results in a real browser: a checker confirms one, looks at a figure that the photo shows differently
 * and corrects it, and sends one to a manager, who settles it. Run it like stage1.mjs.
 * The photo reader only runs on Cloudflare, so its answer is written into the local database.
 */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { base, browser, button, call, drawForm, enter, id, person, photo, problems, register, RIGHT, shot } from "./lib.mjs";

const folder = new URL("../../.cloudflare/state/v3/d1/miniflare-D1DatabaseObject/", import.meta.url);
const database = (sql) => {
  const db = new DatabaseSync(new URL(readdirSync(folder).find((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite"), folder));
  db.exec(sql);
  db.close();
};
try {
  const owner = await person({ width: 1100, height: 900 });
  const checker = await person({ width: 1100, height: 900 });
  const collector = await person({ width: 390, height: 800 });
  for (const [page, name, shown] of [[owner, "boss3", "Thandi M"], [checker, "check3", "Lindiwe D"], [collector, "field3", "Sipho K"]]) {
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
  const stations = ["Hill School", "River Hall", "Market Hall", "Lake School"].map((name, i) => ({ row: i + 2, areas: ["North"], code: `0102${i}`, name, registeredVoters: 500 }));
  await call(owner, "POST", `/tallies/${tally.id}/stations/import`, { levels: ["Province", "Station"], stations });
  await call(owner, "POST", `/tallies/${tally.id}/contests`, { name: "President", areaId: null, candidates: [{ name: "Ama Mensah", party: "Unity Party" }, { name: "John Banda", party: null }] });
  const { user } = await call(collector, "GET", "/me");
  const { areas } = await call(owner, "GET", `/tallies/${tally.id}/areas`);
  await call(owner, "POST", `/tallies/${tally.id}/assignments`, { userId: user.id, areaId: areas[0].id });
  await call(owner, "POST", `/tallies/${tally.id}/status`, { from: "setup", to: "open" });

  // The collector types a 7 as a 1 at River Hall.
  const send = async (station, figures) => {
    await collector.goto(`${base}/tallies/${tally.id}`);
    await collector.getByRole("link", { name: new RegExp(station) }).click();
    await collector.getByRole("link", { name: /Add the result: President/ }).click();
    await collector.getByLabel("Take a photo").setInputFiles(photo(await drawForm(collector, { title: station.toUpperCase() })));
    await collector.getByAltText("Photo 1 of the form").waitFor();
    await enter(collector, figures);
    await button(collector, "Save and send").click();
    await collector.getByText("Sent", { exact: true }).waitFor();
  };
  await send("Hill School", RIGHT);
  await send("River Hall", { ...RIGHT, "Ama Mensah": "170", "Total valid votes": "250", "Total votes cast": "254" });
  await send("Market Hall", RIGHT);
  await send("Lake School", RIGHT);
  const { submissions } = await call(owner, "GET", `/tallies/${tally.id}/submissions`);
  const river = submissions.find((item) => item.station.name === "River Hall").id;
  const { submission } = await call(owner, "GET", `/tallies/${tally.id}/submissions/${river}`);
  const read = { [submission.votes[0].candidateId]: 120, [submission.votes[1].candidateId]: 80, valid: 200, rejected: null, cast: 204 };
  database(`INSERT INTO readings (submission_id, state, figures, read_at) VALUES ('${river}', 'done', '${JSON.stringify(read)}', '2027-05-12T20:00:00.000Z')`);

  // Without a reading, the checker compares by eye.
  await checker.goto(`${base}/tallies/${tally.id}`);
  await checker.getByRole("link", { name: "Check", exact: true }).click();
  await checker.getByRole("heading", { name: /Hill School/ }).waitFor();
  await checker.getByText("4 results left to check").waitFor();
  assert.ok(await button(checker, "The figures are right").isDisabled());
  assert.equal(await checker.getByText("Sipho K").count(), 0);
  await checker.getByLabel("I compared every figure with the photo").check();
  assert.ok(await button(checker, "The figures are right").isDisabled());
  await checker.getByLabel("No, everyone may see them").check();
  await shot(checker, "30-check-by-eye");
  await button(checker, "The figures are right").click();

  // With one, every figure that differs needs a look.
  await checker.getByRole("heading", { name: /River Hall/ }).waitFor();
  await checker.getByText("3 figures in the photo seem different.").waitFor();
  await shot(checker, "31-check-differences");
  await checker.setViewportSize({ width: 360, height: 740 });
  await shot(checker, "32-check-phone");
  await button(checker, "Correct a figure").click();
  assert.ok(await button(checker, "Save the correction").isDisabled());
  for (const name of ["Ama Mensah", "Valid votes", "Votes cast"]) await checker.getByLabel(`I looked at ${name} in the photo`).check();
  await checker.getByLabel("I compared the figures that are not clear with the photo").check();
  await enter(checker, { "Correct figure: Ama Mensah": "120", "Correct figure: Valid votes": "200", "Correct figure: Votes cast": "204" });
  await button(checker, "Save the correction").click();
  await checker.locator(".field-error").waitFor();
  await checker.getByLabel("Why is this corrected?").fill("The collector typed 170 for 120");
  await shot(checker, "33-correct-phone");
  await button(checker, "Save the correction").click();
  await checker.setViewportSize({ width: 1100, height: 900 });

  await checker.getByRole("heading", { name: /Market Hall/ }).waitFor();
  await button(checker, "Send to a manager").click();
  await checker.getByLabel("What is wrong?").fill("The stamp is missing");
  await checker.getByRole("dialog").getByRole("button", { name: "Send" }).click();

  // The photo is still being read, the connection drops for a moment, and then someone else decides first.
  await checker.getByRole("heading", { name: /Lake School/ }).waitFor();
  const lake = submissions.find((item) => item.station.name === "Lake School").id;
  const detail = `**/api/tallies/${tally.id}/submissions/${lake}`;
  await checker.route(detail, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.submission.reading.state = "waiting";
    await route.fulfill({ response, json: body });
  });
  await checker.reload();
  await checker.getByText("The photo is still being read.").waitFor();
  await button(checker, "Correct a figure").click();
  await checker.getByLabel("Correct figure: Ama Mensah").fill("121");
  await checker.route(detail, (route) => route.abort());
  await checker.getByText("No connection.").waitFor();
  assert.equal(await checker.getByLabel("Correct figure: Ama Mensah").inputValue(), "121");
  await checker.unroute(detail);
  const { version } = (await call(owner, "GET", `/tallies/${tally.id}/submissions/${lake}`)).submission;
  await call(owner, "POST", `/tallies/${tally.id}/submissions/${lake}/decisions`, { action: "confirm", version, comparedByEye: true });
  await checker.getByText("Someone else has just decided about this result.").waitFor();
  assert.equal(await checker.getByLabel("Correct figure: Ama Mensah").count(), 0);
  await shot(checker, "38-overtaken");
  await button(checker, "Next result").click();
  await checker.getByRole("heading", { name: "Nothing to check right now" }).waitFor();

  // A corrected figure counts once someone else has confirmed it, and never when the same person says so twice.
  await checker.goto(`${base}/tallies/${tally.id}/results/${river}`);
  await checker.getByText("You corrected these figures, so someone else has to confirm them.").waitFor();
  assert.equal(await button(checker, "The figures are right").count(), 0);
  await owner.goto(`${base}/tallies/${tally.id}/results/${river}`);
  await owner.getByLabel("I compared the figures that are not clear with the photo").check();
  await owner.getByLabel("Yes, keep them within the team").check();
  await shot(owner, "39-confirm-correction");
  await button(owner, "The figures are right").click();
  await owner.getByText("Only your team can see the photos.").waitFor();

  // The owner settles the other one, and everything is in the log.
  await owner.goto(`${base}/tallies/${tally.id}/results`);
  await owner.getByText("3 verified, 0 to check, 1 with a manager.").waitFor();
  await shot(owner, "34-results-states");
  await owner.getByLabel("Show", { exact: true }).selectOption("disputed");
  await owner.locator(".list > li").nth(1).waitFor({ state: "detached" });
  await owner.getByRole("link", { name: /Market Hall/ }).click();
  await owner.getByText("The stamp is missing").waitFor();
  await button(owner, "Reject").click();
  await owner.getByLabel("What is wrong?").fill("The form was not stamped");
  await owner.getByRole("dialog").getByRole("button", { name: "Reject" }).click();
  await owner.getByText("The form was not stamped").waitFor();
  await owner.goto(`${base}/tallies/${tally.id}/results/${river}`);
  await owner.getByText("Ama Mensah: 170 became 120").waitFor();
  await shot(owner, "35-corrected");
  await owner.goto(`${base}/teams/${team.id}/activity`);
  await owner.getByText("corrected a result").waitFor();
  await button(owner, "Check the log").click();
  await owner.getByText(/The log is complete/).waitFor();
  await shot(owner, "36-activity");
  await owner.setViewportSize({ width: 360, height: 740 });
  await shot(owner, "37-activity-phone");
  assert.deepEqual(problems, []);
  console.log("Stage 3 works from start to finish.");
} catch (error) {
  if (process.env.SHOTS) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    for (const [i, page] of pages.entries()) await page.screenshot({ path: `${process.env.SHOTS}/failed-stage3-${i}.png`, fullPage: true }).catch(() => {});
  }
  console.error(problems.join("\n"));
  throw error;
} finally {
  await browser.close();
}
