import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { assignments } from "./assignments";
import { auth, signedIn } from "./auth";
import { contests } from "./contests";
import { ApiError, type App, type Env, notFound } from "./http";
import { checking } from "./checking";
import { collecting } from "./collecting";
import { results } from "./results";
import { linkAll, linkLog, log } from "./log";
import { readWaiting } from "./reading";
import { official, publicOfficial } from "./official";
import { isOperator, operator } from "./operator";
import { publicResults } from "./published";
import { cleanUp } from "./photos";
import { createTally, tallies } from "./tallies";
import { invitations, teams } from "./teams";
import { publishTemplate, templates } from "./templates";

const app = new Hono<App>().basePath("/api");

app.use(async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    // Browsers only let a page on this site send the extra header, so other sites cannot act for the person.
    const origin = c.req.header("Origin");
    if (c.req.header("X-Vhota") !== "1" || (origin !== undefined && origin !== new URL(c.req.url).origin)) {
      throw new ApiError("csrf", "This request did not come from the Vhota site.");
    }
  }
  await next();
  const teamId = c.get("logged");
  if (teamId) c.executionCtx.waitUntil(linkLog(c.env, teamId));
});

app.get("/me", signedIn, async (c) => {
  const user = c.get("user");
  const found = await c.env.DB.prepare(
    "SELECT t.id, t.name, m.role FROM members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = ? ORDER BY m.joined_at",
  )
    .bind(user.id)
    .all();
  return c.json({ user, teams: found.results, operator: isOperator(c.env, user.id) });
});
app.route("/auth", auth);
app.post("/teams/:teamId/tallies", signedIn, createTally);
app.route("/teams/:teamId/log", log);
app.route("/teams", teams);
app.route("/invitations", invitations);
app.post("/tallies/:tallyId/template", signedIn, publishTemplate);
app.route("/tallies/:tallyId/contests/:contestId/official", official);
app.route("/tallies/:tallyId/contests", contests);
app.route("/tallies/:tallyId/assignments", assignments);
app.route("/tallies/:tallyId", collecting);
app.route("/tallies/:tallyId", results);
app.route("/tallies/:tallyId", checking);
app.route("/tallies", tallies);
app.route("/templates", templates);
app.route("/public/tallies/:tallyId/official", publicOfficial);
app.route("/public/tallies", publicResults);
app.route("/operator", operator);

app.notFound((c) => {
  const { code, message, status } = notFound();
  return c.json({ error: { code, message } }, status as ContentfulStatusCode);
});
app.onError((error, c) => {
  if (error instanceof ApiError) {
    const { code, message, field, status } = error;
    return c.json({ error: { code, message, ...(field && { field }) } }, status as ContentfulStatusCode);
  }
  // The message of an unexpected error can hold what a person typed, so only its type is logged.
  console.error(`Unexpected ${error.name} in ${c.req.method} request`);
  return c.json({ error: { code: "internal", message: "Something went wrong on our side. Try again." } }, 500);
});

export default {
  fetch: app.fetch,
  scheduled: (_controller, env, context) => context.waitUntil(Promise.allSettled([cleanUp(env), linkAll(env), readWaiting(env)])),
} satisfies ExportedHandler<Env>;
