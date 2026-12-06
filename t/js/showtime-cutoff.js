/*
 * showtime-cutoff.js — client-side, because the site is static.
 *
 * The Eleventy build filters "upcoming vs past" against build-time `now`, but
 * GitHub Pages only rebuilds on push, so between deploys that clock is stale:
 * plays that have already happened linger, and nothing can know it is now
 * inside the "2h before curtain" online-sales window. Both are decided here, in
 * the browser, against the real current time.
 *
 * Two jobs:
 *   1. PAST  — a showtime whose start time has passed is removed from the page
 *              (upcoming list, calendar, modals) and any container it emptied
 *              (day section, month, rail chip, homepage play card) is pruned
 *              too. Whatever else the build derived from its stale clock is then
 *              redone: the 3-ticket cap and "+N" on play cards, card order, the
 *              homepage's 3 plays (later ones are built `hidden` as spares) and
 *              the Kalendarz "Dziś" chip.
 *   2. CLOSED — our online seller (Biletomat) shuts ~2h before curtain, so an
 *              online "buy" row inside that window swaps to the "sales closed —
 *              call to reserve" state (see _includes/sales_closed.html). Weekday
 *              rows are already phone-only, so only weekend buy rows can close.
 *
 * TIMEZONE: showtimes are authored as Europe/Warsaw wall-clock (stored with a
 * `Z` suffix but formatted in UTC on build, so data-showtime is the intended
 * local wall-clock, e.g. "2026-09-28T09:30"). We compare wall-clock to
 * wall-clock: "now" is reduced to Warsaw wall-clock and both sides are parsed in
 * the same (browser-local) frame, so the browser's own offset cancels and DST
 * never skews the 2h window.
 *
 * This file is loaded `defer` from _layouts/t.html, so it runs after the DOM is
 * parsed but BEFORE DOMContentLoaded — i.e. before the Kalendarz's inline
 * category-filter listener, which then operates on the already-pruned DOM.
 */
(function () {
  "use strict";

  var CUTOFF_MS = 2 * 60 * 60 * 1000; // online sales close 2h before curtain

  // Current time reduced to Europe/Warsaw wall-clock, read back as a local
  // timestamp so it is comparable with Date.parse(data-showtime). Also records
  // the Warsaw calendar day (TODAY_*) for the Kalendarz "Dziś" chip.
  var TODAY_KEY = null; // "YYYYMMDD"
  var TODAY_MONTH = null; // 0-11
  var TODAY_DAY = null; // 1-31
  function warsawNowMs() {
    try {
      var parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/Warsaw",
        hour12: false,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }).formatToParts(new Date());
      var p = {};
      parts.forEach(function (x) {
        p[x.type] = x.value;
      });
      var h = p.hour === "24" ? "00" : p.hour; // some engines emit 24 at midnight
      TODAY_KEY = p.year + p.month + p.day;
      TODAY_MONTH = parseInt(p.month, 10) - 1;
      TODAY_DAY = parseInt(p.day, 10);
      return Date.parse(p.year + "-" + p.month + "-" + p.day + "T" + h + ":" + p.minute + ":" + p.second);
    } catch (e) {
      // No Intl / unknown zone: fall back to the device clock. Worst case the
      // 2h window is off by the device's offset from Warsaw — still degrades to
      // "roughly right" rather than breaking the page.
      var d = new Date();
      TODAY_MONTH = d.getMonth();
      TODAY_DAY = d.getDate();
      TODAY_KEY = d.getFullYear() + String(TODAY_MONTH + 1).padStart(2, "0") + String(TODAY_DAY).padStart(2, "0");
      return d.getTime();
    }
  }

  var NOW = warsawNowMs();

  function showtimeMs(el) {
    return Date.parse(el.getAttribute("data-showtime"));
  }

  // ---- 1. Remove past showtimes, then prune whatever they emptied ----------
  function prunePast() {
    document.querySelectorAll("[data-showtime]").forEach(function (el) {
      var t = showtimeMs(el);
      if (!isNaN(t) && NOW >= t) {
        el.remove();
      }
    });

    // Kalendarz: drop day sections with no shows left, then their rail chips,
    // empty rail groups, and empty month blocks.
    document.querySelectorAll(".ksf-day-sec").forEach(function (sec) {
      if (!sec.querySelector(".ksf-stub")) sec.remove();
    });
    document.querySelectorAll('.ksf-rail-day[href^="#d"]').forEach(function (a) {
      var id = a.getAttribute("href").slice(1);
      if (!document.getElementById(id)) a.remove();
    });
    document.querySelectorAll(".ksf-rail-group").forEach(function (g) {
      if (!g.querySelector(".ksf-rail-day")) g.remove();
    });
    document.querySelectorAll(".ksf-month-block").forEach(function (b) {
      if (!b.querySelector(".ksf-day-sec")) b.remove();
    });

    // Play cards whose showtimes have all passed: on the homepage "Najbliższe
    // spektakle" row the card is dropped; elsewhere (Spektakle catalogue) the
    // play stays listed and only its emptied "Najbliższe spektakle" block goes.
    document.querySelectorAll(".pcard").forEach(function (card) {
      var list = card.querySelector(".pc-tickets");
      if (list && !list.querySelector(".pc-ticket")) {
        if (card.closest("#home-upcoming")) {
          var col = card.closest('[class*="col-"]');
          (col || card).remove();
        } else {
          (card.querySelector(".pc-terminy") || list).remove();
        }
      }
    });

    recapTickets();
    promoteHomeSpares();
    var grid = document.querySelector("[data-masonry]");
    if (grid) resortCards(grid);
    markToday();
    revealEmptyStates();
  }

  // The build capped each card at 3 visible tickets (+ "+N kolejnych
  // terminów"). Pruning removes from the FRONT, so re-apply the cap to the
  // tickets that are left — otherwise every survivor is a hidden "extra".
  var CAP = 3;
  function recapTickets() {
    document.querySelectorAll(".pc-terminy").forEach(function (box) {
      var tickets = box.querySelectorAll(".pc-ticket");
      tickets.forEach(function (t, i) {
        t.classList.toggle("pc-ticket--extra", i >= CAP);
      });
      var more = box.querySelector(".pc-more");
      if (!more) return;
      var extra = tickets.length - CAP;
      if (extra > 0) {
        more.setAttribute("data-extra", String(extra));
      } else {
        var toggle = box.querySelector(".pc-more-toggle");
        if (toggle) toggle.remove();
        more.remove();
      }
    });
  }

  // Homepage: the build renders every upcoming play, showing the first 3 and
  // hiding the rest. After pruning, re-order by each play's next surviving
  // showtime (the build ordered by showtimes that may have passed since) and
  // show the first 3.
  function promoteHomeSpares() {
    var row = document.getElementById("home-upcoming");
    if (!row) return;
    resortCards(row).forEach(function (col, i) {
      col.hidden = i >= CAP;
    });
  }

  // Re-order a row's play-card columns by next surviving showtime, then title
  // (same order the build produces: dated plays first, dateless A–Z). Used on
  // the homepage row and the Spektakle masonry grid (which lays out on load,
  // after this runs).
  function resortCards(row) {
    var cols = Array.prototype.filter.call(row.children, function (el) {
      return el.querySelector(".pcard");
    });
    function next(col) {
      var t = col.querySelector(".pc-ticket");
      return t ? showtimeMs(t) : Infinity;
    }
    function title(col) {
      var h = col.querySelector(".pc-title");
      return h ? h.firstChild.textContent.trim() : "";
    }
    cols.sort(function (a, b) {
      var d = next(a) - next(b);
      if (d === d && d !== 0) return d; // d is NaN for Infinity - Infinity
      return title(a) < title(b) ? -1 : title(a) > title(b) ? 1 : 0;
    });
    cols.forEach(function (col) {
      row.appendChild(col);
    });
    return cols;
  }

  // Kalendarz rail: the "Dziś" chip was baked at build time (in UTC). Re-derive
  // it from today's Warsaw calendar day.
  var MONTH_SLUGS = ["styczen", "luty", "marzec", "kwiecien", "maj", "czerwiec", "lipiec", "sierpien", "wrzesien", "pazdziernik", "listopad", "grudzien"];
  var MONTH_TITLES = ["Styczeń", "Luty", "Marzec", "Kwiecień", "Maj", "Czerwiec", "Lipiec", "Sierpień", "Wrzesień", "Październik", "Listopad", "Grudzień"];
  function markToday() {
    var rail = document.querySelector(".ksf-rail");
    if (!rail || !TODAY_KEY) return;
    // Drop the build-time placeholder chip and any stale "Dziś" label.
    rail.querySelectorAll(".ksf-rail-today").forEach(function (el) {
      el.remove();
    });
    rail.querySelectorAll(".ksf-rail-day.is-today").forEach(function (a) {
      a.classList.remove("is-today");
      a.removeAttribute("title");
      var dow = a.querySelector(".ksf-rail-dow");
      if (dow && a.getAttribute("data-dow")) dow.textContent = a.getAttribute("data-dow");
    });
    rail.querySelectorAll(".ksf-rail-group").forEach(function (g) {
      if (!g.querySelector(".ksf-rail-day")) g.remove();
    });
    // Today still has upcoming shows: label its chip.
    var chip = rail.querySelector('.ksf-rail-day[href="#d' + TODAY_KEY + '"]');
    if (chip) {
      chip.classList.add("is-today");
      chip.title = "Dzisiaj";
      chip.querySelector(".ksf-rail-dow").textContent = "Dziś";
      return;
    }
    // No show left today: a non-link "Dziś" chip right after the current
    // month's label (creating that month group if all its days have passed).
    var slug = MONTH_SLUGS[TODAY_MONTH];
    var group = rail.querySelector('.ksf-rail-group[data-month="' + slug + '"]');
    if (!group) {
      group = document.createElement("span");
      group.className = "ksf-rail-group";
      group.setAttribute("data-month", slug);
      group.innerHTML = '<span class="ksf-rail-mon">' + MONTH_TITLES[TODAY_MONTH] + "</span>";
      rail.insertBefore(group, rail.firstChild);
    }
    var today = document.createElement("span");
    today.className = "ksf-rail-day is-today ksf-rail-today";
    today.title = "Dzisiaj";
    today.innerHTML = '<span class="ksf-rail-dow">Dziś</span><span class="ksf-rail-num">' + TODAY_DAY + "</span>";
    var label = group.querySelector(".ksf-rail-mon");
    group.insertBefore(today, label ? label.nextSibling : group.firstChild);
  }

  // If pruning emptied a whole view, surface the site's existing "nothing
  // scheduled" wording instead of a blank page.
  function revealEmptyStates() {
    // Kalendarz — the bar + months are gone; show a message once.
    var bar = document.querySelector(".ksf-bar");
    if (bar && !document.querySelector(".ksf-stub")) {
      bar.style.display = "none";
      if (!document.getElementById("ksf-allpast")) {
        var msg = document.createElement("p");
        msg.id = "ksf-allpast";
        msg.className = "text-center my-4";
        msg.innerHTML = "<i>Aktualnie nie mamy zaplanowanych spektakli. Zajrzyj wkrótce!</i>";
        bar.parentNode.insertBefore(msg, bar.nextSibling);
      }
    }
    // Homepage — the "Najbliższe spektakle" row is empty. Count cards, not
    // row.children: markdown wraps the Liquid output in empty <p>s.
    var row = document.getElementById("home-upcoming");
    if (row) {
      var homeCards = row.querySelectorAll(".pcard");
      if (homeCards.length === 0 && !document.getElementById("home-allpast")) {
        var hm = document.createElement("p");
        hm.id = "home-allpast";
        hm.className = "text-center my-4";
        hm.innerHTML = '<i>Brak zaplanowanych spektakli. Zajrzyj do <a href="repertuar.html">Kalendarza</a>.</i>';
        row.parentNode.insertBefore(hm, row.nextSibling);
      }
    }
  }

  // ---- 2. Toggle the sales-closed state on online buy rows -----------------
  function applyClosed() {
    document.querySelectorAll("[data-showtime]").forEach(function (el) {
      var buy = el.querySelector(".pc-buy, .ksf-buy");
      if (!buy) return; // weekday/phone/"wkrótce" rows never "close"
      var t = showtimeMs(el);
      if (isNaN(t)) return;
      el.classList.toggle("is-sales-closed", NOW < t && NOW >= t - CUTOFF_MS);
    });
  }

  prunePast();
  applyClosed();
})();
