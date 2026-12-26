import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { cleanUp } from "../../src/server/photos";
import { latinDigits } from "../../src/shared/text";

it("reads digits of other scripts", () => {
  expect(latinDigits("٣٤٠ ३०९ ۱۲ 57 ০৯")).toBe("340 309 12 57 09");
});

it("deletes photos that no result used after 7 days, with their files", async () => {
  const e = env as any;
  const day = 86_400_000;
  const ago = (days: number) => new Date(Date.now() - days * day).toISOString();
  await e.DB.batch([
    e.DB.prepare("INSERT INTO users (id, username, display_name, password_hash, recovery_hash, created_at) VALUES ('u', 'clean', 'C', 'x', 'y', '')"),
    e.DB.prepare("INSERT INTO teams (id, name, created_at) VALUES ('t', 'T', '')"),
    e.DB.prepare("INSERT INTO structures (id, levels) VALUES ('s', '[]')"),
    e.DB.prepare("INSERT INTO tallies (id, team_id, structure_id, name, country, election_date, created_at) VALUES ('y', 't', 's', 'Y', 'ZA', '', '')"),
    ...[["old", 8], ["new", 6]].map(([id, days]) =>
      e.DB.prepare("INSERT INTO photos (id, tally_id, user_id, storage_key, sha256, created_at) VALUES (?1, 'y', 'u', ?1, 'h', ?2)").bind(id, ago(days as number))),
  ]);
  for (const key of ["old", "new"]) await e.PHOTOS.put(key, "photo");
  await cleanUp(e);
  expect((await e.DB.prepare("SELECT id FROM photos").all()).results).toEqual([{ id: "new" }]);
  expect((await e.PHOTOS.list()).objects.map((file: any) => file.key)).toEqual(["new"]);
});
