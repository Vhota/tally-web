/**
 * Compares the count with official results in a real browser: one file with a column for each candidate, one
 * with a row for each candidate, and the public comparison. Run it like stage1.mjs.
 */
import assert from "node:assert/strict";
import { base, browser, button, call, drawForm, enter, id, person, photo, problems, register, RIGHT, shot } from "./lib.mjs";

try {
  const owner = await person({ width: 1100, height: 900 });
  const collector = await person({ width: 390, height: 800 });
  const checker = await person({ width: 1100, height: 900 });
  const visitor = await person({ width: 360, height: 740 });
  for (const [page, name, shown] of [[owner, "boss5", "Thandi M"], [checker, "check5", "Lindiwe D"], [collector, "field5", "Sipho K"]]) {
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
  {
    const name = "President";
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
  await decide(await send("Hill School", RIGHT), { action: "confirm" });
  await decide(await send("River Hall", RIGHT), { action: "confirm" });

  const csv = (rows) => ({ name: "official.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
  await owner.goto(`${base}/tallies/${tally.id}`);
  await owner.getByRole("link", { name: "Official", exact: true }).click();
  await button(owner, "Upload official results").click();
  await owner.getByLabel("Spreadsheet").setInputFiles(csv(["Station code,Unity Party,John Banda,Total valid votes,Spoilt votes", "01020,120,80,200,4", "01021,150,80,230,4", "01022,1,2,3,0", "09999,1,1,2,0"]));
  await owner.getByLabel("Who published it").fill("The electoral commission");
  await owner.getByLabel("Published on").fill("2027-05-16");
  await owner.getByLabel("Web address").fill("https://commission.example/results");
  assert.equal(await owner.getByLabel("Ama Mensah (Unity Party)").evaluate((select) => select.selectedOptions[0].text), "Unity Party");
  await shot(owner, "50-official-match");
  await owner.setViewportSize({ width: 360, height: 740 });
  await shot(owner, "51-official-match-phone");
  await owner.setViewportSize({ width: 1100, height: 900 });
  await button(owner, "Check the file").click();
  await owner.getByRole("heading", { name: "3 places found" }).waitFor();
  await owner.getByText("1 row could not be used").click();
  await owner.getByText("Row 5: 09999 is not in this tally.").waitFor();
  await button(owner, "Save and compare").click();
  await owner.getByRole("heading", { name: "01021 River Hall" }).waitFor();
  assert.equal(await owner.getByRole("heading", { name: "01020 Hill School" }).count(), 0);
  await owner.getByRole("row", { name: "Ama Mensah 120 150 −30" }).waitFor();
  await shot(owner, "52-official-compared");
  await owner.getByLabel("Show", { exact: true }).selectOption("The same");
  await owner.getByRole("heading", { name: "01020 Hill School" }).waitFor();

  // The next version has a row for each candidate, and it agrees.
  await button(owner, "Upload newer results").click();
  const long = ["01020", "01021"].flatMap((code) => [`${code},Ama Mensah,120`, `${code},JOHN BANDA,80`, `${code},Someone else,1`]);
  await owner.getByLabel("Spreadsheet").setInputFiles(csv(["Station code,Candidate,Votes", ...long]));
  await owner.getByLabel("Who published it").fill("The electoral commission, corrected");
  await owner.getByLabel("Published on").fill("2027-05-20");
  await owner.getByText("1 name will be left out.").waitFor();
  await shot(owner, "53-official-long");
  await button(owner, "Check the file").click();
  await owner.getByRole("heading", { name: "2 places found" }).waitFor();
  await button(owner, "Save and compare").click();
  await owner.getByRole("heading", { name: "No differences" }).waitFor();
  await owner.getByText("1 station of this contest is not in the official results.").waitFor();
  await owner.getByRole("heading", { name: "Every upload" }).waitFor();

  // Everyone sees it once the owner says so.
  await call(owner, "POST", `/tallies/${tally.id}/visibility`, { visibility: "public", checkedLaw: true });
  await visitor.goto(`${base}/results/${tally.id}`);
  await visitor.getByText("2 of 3 stations verified").waitFor();
  assert.equal(await visitor.getByText("Compared with the official results").count(), 0);
  await button(owner, "Make the comparison public").click();
  await button(owner, "Make it public").click();
  await owner.getByText("Everyone can see this comparison while the results are public.").waitFor();
  await visitor.getByRole("link", { name: "See the comparison" }).click();
  await visitor.getByText("A difference is something to look into.").waitFor();
  await visitor.getByRole("heading", { name: "No differences" }).waitFor();
  await visitor.getByLabel("Show", { exact: true }).selectOption("Every place");
  await visitor.getByRole("heading", { name: "01021 River Hall" }).waitFor();
  assert.equal(await visitor.getByText("Thandi").count(), 0);
  await shot(visitor, "54-official-public-phone");
  await visitor.setViewportSize({ width: 1100, height: 900 });
  await shot(visitor, "55-official-public");
  assert.deepEqual(problems, []);
  console.log("The comparison with official results works from start to finish.");
} catch (error) {
  if (process.env.SHOTS) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    for (const [i, page] of pages.entries()) await page.screenshot({ path: `${process.env.SHOTS}/failed-official-${i}.png`, fullPage: true }).catch(() => {});
  }
  console.error(problems.join("\n"));
  throw error;
} finally {
  await browser.close();
}
