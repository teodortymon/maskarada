/*
 * Regression tests for t/js/showtime-cutoff.js: a page built at one moment
 * (GitHub Pages only rebuilds on push, so the build-time clock goes stale) must
 * show the same "today" and upcoming plays as a fresh build would, once the
 * script has run in the browser against the real current time.
 *
 * The fixtures copy the markup the templates emit (t/repertuar.md,
 * t/index.md, t/spektakle.md, _includes/play_card.html, play_tickets.html).
 * Showtimes are Warsaw wall-clock ("fake UTC", see the script's header).
 *
 * Run: mise run test
 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

// The script must not depend on the visitor's timezone: run far from Warsaw.
process.env.TZ = "Pacific/Auckland";

const ROOT = path.join(__dirname, "..");
const SCRIPT = fs.readFileSync(path.join(ROOT, "t/js/showtime-cutoff.js"), "utf8");

// Load `body`, stop the browser clock at the instant `nowIso`, run the script.
function run(body, nowIso) {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>${body}</body></html>`, { runScripts: "outside-only" });
  const fixed = Date.parse(nowIso);
  assert.ok(!Number.isNaN(fixed), `bad instant ${nowIso}`);
  dom.window.eval(
    `Date = (function (R) { return class extends R { constructor(...a) { if (a.length) super(...a); else super(${fixed}); } static now() { return ${fixed}; } }; })(Date);`,
  );
  dom.window.eval(SCRIPT);
  return dom.window.document;
}

const text = (el) => el.textContent.replace(/\s+/g, " ").trim();

// ---- Kalendarz (t/repertuar.md) ---------------------------------------------
const DOW = ["Nd", "Pn", "Wt", "Śr", "Czw", "Pt", "Sob"];

function railChip(day, isToday) {
  const key = day.replace(/-/g, "");
  const dow = DOW[new Date(`${day}T12:00:00Z`).getUTCDay()];
  const num = String(Number(day.slice(8)));
  return isToday
    ? `<a class="ksf-rail-day is-today" data-event-type="weekend" data-dow="${dow}" href="#d${key}" title="Dzisiaj"><span class="ksf-rail-dow">Dziś</span><span class="ksf-rail-num">${num}</span></a>`
    : `<a class="ksf-rail-day" data-event-type="weekend" data-dow="${dow}" href="#d${key}"><span class="ksf-rail-dow">${dow}</span><span class="ksf-rail-num">${num}</span></a>`;
}

const PLACEHOLDER = (num) =>
  `<span class="ksf-rail-day is-today ksf-rail-today" title="Dzisiaj"><span class="ksf-rail-dow">Dziś</span><span class="ksf-rail-num">${num}</span></span>`;

// months: [{slug, title, showtimes: ["2026-12-06T11:00", ...], placeholder?: day, today?: "YYYY-MM-DD"}]
function kalendarz(months) {
  const groups = months
    .map((m) => {
      const days = [...new Set(m.showtimes.map((s) => s.slice(0, 10)))];
      const chips = days.map((d) => railChip(d, d === m.today)).join("");
      const ph = m.placeholder ? PLACEHOLDER(m.placeholder) : "";
      return `<span class="ksf-rail-group" data-month="${m.slug}"><span class="ksf-rail-mon">${m.title}</span>${ph}${chips}</span>`;
    })
    .join("\n");
  const blocks = months
    .map((m) => {
      const days = [...new Set(m.showtimes.map((s) => s.slice(0, 10)))];
      const secs = days
        .map((d) => {
          const stubs = m.showtimes
            .filter((s) => s.startsWith(d))
            .map((s) => `<article class="ksf-stub" data-event-type="weekend" data-showtime="${s}"></article>`)
            .join("");
          return `<section class="ksf-day-sec" id="d${d.replace(/-/g, "")}" data-event-type="weekend">${stubs}</section>`;
        })
        .join("");
      return `<div class="ksf-month-block"><div class="ksf-month-header"><span class="ksf-month-name">${m.title}</span></div>${secs}</div>`;
    })
    .join("\n");
  return `<div class="ksf-bar"><div class="ksf-filter"></div><div class="ksf-rail">\n${groups}\n</div></div>\n${blocks}`;
}

// "Grudzień Dziś 6 Nd 13" — one string per rail month group, as read on screen.
const chipText = (el) =>
  el.classList.contains("ksf-rail-mon")
    ? el.textContent
    : `${el.querySelector(".ksf-rail-dow").textContent} ${el.querySelector(".ksf-rail-num").textContent}`;
const rail = (doc) => [...doc.querySelectorAll(".ksf-rail-group")].map((g) => [...g.children].map(chipText).join(" "));
const todayChips = (doc) => [...doc.querySelectorAll(".ksf-rail .is-today")].map(chipText);

// What production served on 2026-12-06: built 2026-11-17 18:00 UTC, so the
// rail still says "Listopad · Dziś 17".
const BUILT_NOV_17 = kalendarz([
  { slug: "listopad", title: "Listopad", placeholder: 17, showtimes: ["2026-11-21T11:00", "2026-11-22T11:00"] },
  {
    slug: "grudzien",
    title: "Grudzień",
    showtimes: ["2026-12-06T11:00", "2026-12-06T16:00", "2026-12-13T11:00", "2026-12-20T11:00"],
  },
]);

test("Kalendarz: the stale build-time 'Dziś' moves to today's chip (6 Dec still has a 16:00 show)", () => {
  const doc = run(BUILT_NOV_17, "2026-12-06T12:00:00+01:00");
  assert.deepEqual(rail(doc), ["Grudzień Dziś 6 Nd 13 Nd 20"]);
  assert.deepEqual(todayChips(doc), ["Dziś 6"]);
  assert.equal(doc.querySelector(".is-today").getAttribute("href"), "#d20261206");
  assert.equal(doc.querySelector(".is-today").title, "Dzisiaj");
});

test("Kalendarz: no show left today -> a 'Dziś' placeholder right after the month label", () => {
  const doc = run(BUILT_NOV_17, "2026-12-06T17:00:00+01:00");
  assert.deepEqual(rail(doc), ["Grudzień Dziś 6 Nd 13 Nd 20"]);
  const today = doc.querySelector(".ksf-rail-today");
  assert.ok(today && !today.hasAttribute("href"), "placeholder is not a link");
  assert.equal(today.previousElementSibling.className, "ksf-rail-mon");
});

test("Kalendarz: today is the Warsaw date, not the UTC date (00:30 in Warsaw)", () => {
  // 2026-12-12T23:30Z is already Sunday 13 Dec in Warsaw.
  const doc = run(BUILT_NOV_17, "2026-12-12T23:30:00Z");
  assert.deepEqual(rail(doc), ["Grudzień Dziś 13 Nd 20"]);
  assert.equal(doc.querySelector(".is-today").getAttribute("href"), "#d20261213");
});

test("Kalendarz: a month whose days have all passed gets its group back for 'Dziś'", () => {
  const doc = run(
    kalendarz([
      { slug: "listopad", title: "Listopad", placeholder: 17, showtimes: ["2026-11-21T11:00"] },
      { slug: "styczen", title: "Styczeń", showtimes: ["2027-01-10T11:00"] },
    ]),
    "2026-12-06T12:00:00+01:00",
  );
  assert.deepEqual(rail(doc), ["Grudzień Dziś 6", "Styczeń Nd 10"]);
});

test("Kalendarz: a chip wrongly baked as 'Dziś' gets its weekday back", () => {
  // Built at 00:30 Warsaw on 13 Dec: the UTC build date (12 Dec) marked the
  // wrong day. Here the stale label sits on a day that is still ahead.
  const doc = run(
    kalendarz([
      {
        slug: "grudzien",
        title: "Grudzień",
        today: "2026-12-20",
        showtimes: ["2026-12-13T11:00", "2026-12-20T11:00"],
      },
    ]),
    "2026-12-13T09:00:00+01:00",
  );
  assert.deepEqual(rail(doc), ["Grudzień Dziś 13 Nd 20"]);
  const dec20 = doc.querySelector('[href="#d20261220"]');
  assert.ok(!dec20.classList.contains("is-today"));
  assert.ok(!dec20.hasAttribute("title"));
});

test("Kalendarz: everything past -> bar hidden and the 'nothing scheduled' message", () => {
  const doc = run(BUILT_NOV_17, "2027-01-05T12:00:00+01:00");
  assert.equal(doc.querySelector(".ksf-bar").style.display, "none");
  assert.equal(doc.querySelectorAll("#ksf-allpast").length, 1);
  assert.equal(doc.querySelectorAll(".ksf-day-sec").length, 0);
});

// ---- Play cards (_includes/play_card.html + play_tickets.html) --------------
let cardSeq = 0;
function card(title, showtimes) {
  const id = `play${++cardSeq}`;
  const extra = showtimes.length - 3;
  const tickets = showtimes
    .map(
      (s, i) =>
        `<article class="pc-ticket${i >= 3 ? " pc-ticket--extra" : ""}" data-event-type="weekend" data-showtime="${s}"><div class="pc-tbody"><a href="#" class="pc-buy stretched-link">Kup bilet</a></div></article>`,
    )
    .join("");
  const more =
    extra > 0
      ? `<input type="checkbox" id="pc-more-${id}" class="pc-more-toggle" hidden><label for="pc-more-${id}" class="pc-more" data-extra="${extra}"></label>`
      : "";
  const terminy = showtimes.length
    ? `<div class="pc-terminy"><p class="pc-terminy-label">Najbliższe spektakle</p><div class="pc-tickets">${tickets}</div>${more}</div>`
    : "";
  return `<div class="card my-2 pcard"><div class="card-body"><h3 class="pc-title">${title}<span class="badge">nowa premiera</span></h3><button class="pc-details">Szczegóły spektaklu →</button>${terminy}</div></div>`;
}

// Visible tickets of a card, and its "+N" (null when there is no unfold button).
function shown(c) {
  return {
    title: c.querySelector(".pc-title").firstChild.textContent.trim(),
    dates: [...c.querySelectorAll(".pc-ticket:not(.pc-ticket--extra)")].map((t) => t.getAttribute("data-showtime")),
    more: c.querySelector(".pc-more") ? Number(c.querySelector(".pc-more").getAttribute("data-extra")) : null,
  };
}

// ---- Homepage (t/index.md) --------------------------------------------------
// Every upcoming play is rendered; the first 3 visible, the rest `hidden`.
// Markdown wraps the Liquid output in empty <p>s, as on the live page.
function home(plays, { builtEmpty = false } = {}) {
  const cols = plays
    .map(
      ([title, showtimes], i) =>
        `<div class="col-12 col-md-6 col-lg-4"${i >= 3 ? " hidden" : ""}>${card(title, showtimes)}</div>`,
    )
    .join("\n<p></p>\n");
  const empty = builtEmpty
    ? `<p class="text-center my-4" id="home-allpast"><i>Brak zaplanowanych spektakli.</i></p>`
    : "";
  return `<main class="page-main"><div class="row justify-content-center" id="home-upcoming">\n<p></p>\n${cols}\n<p></p>\n</div>${empty}</main>`;
}

const visibleHome = (doc) =>
  [...doc.querySelectorAll("#home-upcoming .pcard")].filter((c) => !c.closest("[hidden]")).map(shown);

// Built 17 Nov: November plays first, Elfy (19 dates) after them.
const ELFY = [
  "2026-11-29T11:00",
  "2026-12-05T11:00",
  "2026-12-05T16:00",
  "2026-12-06T16:00",
  "2026-12-12T11:00",
  "2026-12-13T11:00",
];
const HOME_NOV_17 = home([
  ["Królowa Myszy", ["2026-11-21T11:00", "2026-11-28T11:00"]],
  ["Calineczka", ["2026-11-22T11:00"]],
  ["Elfy i fabryka prezentów", ELFY],
  ["Wesołe Koty", ["2026-12-07T09:30", "2026-12-14T09:30"]],
  ["Śnieżny show", ["2026-12-19T11:00"]],
]);

test("Homepage: plays whose shows have passed are replaced by the next upcoming ones", () => {
  const doc = run(HOME_NOV_17, "2026-12-06T12:00:00+01:00");
  assert.deepEqual(visibleHome(doc), [
    {
      title: "Elfy i fabryka prezentów",
      dates: ["2026-12-06T16:00", "2026-12-12T11:00", "2026-12-13T11:00"],
      more: null,
    },
    { title: "Wesołe Koty", dates: ["2026-12-07T09:30", "2026-12-14T09:30"], more: null },
    { title: "Śnieżny show", dates: ["2026-12-19T11:00"], more: null },
  ]);
  assert.equal(doc.getElementById("home-allpast"), null);
});

test("Homepage: the 3-ticket cap and '+N' are re-applied to the tickets left", () => {
  const doc = run(HOME_NOV_17, "2026-11-30T12:00:00+01:00");
  const elfy = visibleHome(doc).find((c) => c.title.startsWith("Elfy"));
  assert.deepEqual(elfy, {
    title: "Elfy i fabryka prezentów",
    dates: ["2026-12-05T11:00", "2026-12-05T16:00", "2026-12-06T16:00"],
    more: 2,
  });
});

test("Homepage: all shows past -> the 'nothing scheduled' message, despite markdown's <p>s", () => {
  const doc = run(HOME_NOV_17, "2027-01-05T12:00:00+01:00");
  assert.equal(doc.querySelectorAll("#home-upcoming .pcard").length, 0);
  assert.equal(doc.querySelectorAll("#home-allpast").length, 1);
});

test("Homepage: a build that already said 'nothing scheduled' is not repeated", () => {
  const doc = run(home([], { builtEmpty: true }), "2026-12-06T12:00:00+01:00");
  assert.equal(doc.querySelectorAll("#home-allpast").length, 1);
});

// ---- Spektakle (t/spektakle.md) ---------------------------------------------
function spektakle(plays) {
  const cols = plays.map(([title, showtimes]) => `<div class="col-sm-4">${card(title, showtimes)}</div>`).join("\n");
  return `<div class="row" data-masonry='{"percentPosition": true, "itemSelector": ".col-sm-4" }'>\n${cols}\n</div>`;
}

test("Spektakle: plays stay listed when their dates pass; order and '+N' follow the next date", () => {
  // Build order: by first date, then the dateless plays A–Z.
  const doc = run(
    spektakle([
      ["Królowa Myszy", ["2026-11-21T11:00"]],
      ["Elfy i fabryka prezentów", ELFY],
      ["Wesołe Koty", ["2026-12-07T09:30"]],
      ["Calineczka", []],
      ["Złota Rybka", []],
    ]),
    "2026-12-06T12:00:00+01:00",
  );
  const cards = [...doc.querySelectorAll("[data-masonry] .pcard")].map(shown);
  assert.deepEqual(cards, [
    {
      title: "Elfy i fabryka prezentów",
      dates: ["2026-12-06T16:00", "2026-12-12T11:00", "2026-12-13T11:00"],
      more: null,
    },
    { title: "Wesołe Koty", dates: ["2026-12-07T09:30"], more: null },
    { title: "Calineczka", dates: [], more: null },
    { title: "Królowa Myszy", dates: [], more: null },
    { title: "Złota Rybka", dates: [], more: null },
  ]);
  // The emptied card keeps its title and details link, minus the dates block.
  const krolowa = [...doc.querySelectorAll(".pcard")].find((c) => text(c).startsWith("Królowa Myszy"));
  assert.equal(krolowa.querySelector(".pc-terminy"), null);
  assert.ok(krolowa.querySelector(".pc-details"));
});

// ---- Templates keep the hooks the script relies on --------------------------
test("templates still emit the hooks showtime-cutoff.js needs", () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
  const repertuar = read("t/repertuar.md");
  assert.equal((repertuar.match(/class="ksf-rail-day[^"]*"[^>]*data-dow="\{\{ wd_short\[dw\] \}\}"/g) || []).length, 2);
  assert.match(repertuar, /<span class="ksf-rail-group" data-month="\{\{ miesiac \}\}">/);
  const index = read("t/index.md");
  assert.match(index, /id="home-upcoming"/);
  assert.match(index, /\{% if forloop\.index > 3 %\} hidden\{% endif %\}/);
  assert.match(index, /id="home-allpast"/);
  assert.match(read("_includes/play_tickets.html"), /\{% assign pc_cap = 3 %\}/);
  assert.match(SCRIPT, /var CAP = 3;/);
});
