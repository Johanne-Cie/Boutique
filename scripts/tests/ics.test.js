import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCalendar, foldLine, escapeText } from "../lib/ics.js";
import { computeOrderEvents } from "../lib/schedule.js";
import { cfg, TODAY, products, order } from "./fixtures.js";

const now = new Date("2026-12-04T10:00:00Z");
const unfold = (s) => s.replace(/\r\n /g, "");

test("structure RFC 5545 : CRLF, VTIMEZONE, METHOD, UID, SEQUENCE, VALARM", () => {
  const ics = buildCalendar({ events: computeOrderEvents(order(), products, cfg, TODAY), sequence: 0, now });
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"));
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
  assert.ok(!/[^\r]\n/.test(ics), "toutes les fins de ligne sont CRLF");
  assert.match(ics, /METHOD:PUBLISH/);
  assert.match(ics, /BEGIN:VTIMEZONE\r\nTZID:Europe\/Paris/);
  assert.match(ics, /UID:AbCdEf123456-courses@johanne-cie/);
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 3);
  assert.equal((ics.match(/BEGIN:VALARM/g) || []).length, 3);
  assert.match(ics, /DTSTART;VALUE=DATE:20261214\r\nDTEND;VALUE=DATE:20261215/);
  assert.match(ics, /TRIGGER;RELATED=START:PT8H/);
  assert.match(ics, /DTSTAMP:20261204T100000Z/);
});

test("lignes pliées à 75 octets maximum, sans couper un caractère UTF-8", () => {
  const long = "DESCRIPTION:" + "Bûche glacée à la crème brûlée, éclats de pistache ".repeat(8);
  const folded = foldLine(long);
  for (const l of folded.split("\r\n")) assert.ok(Buffer.byteLength(l, "utf8") <= 75, l);
  assert.equal(unfold(folded), long);
  const ics = buildCalendar({ events: computeOrderEvents(order({ notes: "é".repeat(300) }), products, cfg, TODAY), now });
  for (const l of ics.split("\r\n")) assert.ok(Buffer.byteLength(l, "utf8") <= 75);
});

test("échappement des données client (; , \\ retour à la ligne, injection de propriété)", () => {
  assert.equal(escapeText("a;b,c\\d\ne"), "a\\;b\\,c\\\\d\\ne");
  const evil = order({ notes: "Merci\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:pirate" });
  const ics = unfold(buildCalendar({ events: computeOrderEvents(evil, products, cfg, TODAY), now }));
  assert.equal((ics.match(/^BEGIN:VEVENT$/gm) || []).length, 3, "aucun événement injecté");
  assert.ok(!/^SUMMARY:pirate/m.test(ics));
});

test("annulation : METHOD:CANCEL, mêmes UID, SEQUENCE incrémenté, STATUS:CANCELLED", () => {
  const events = computeOrderEvents(order(), products, cfg, TODAY).map((e) => ({ uid: e.uid, date: e.date, title: "x" }));
  const ics = buildCalendar({ method: "CANCEL", events, sequence: 1, now });
  assert.match(ics, /METHOD:CANCEL/);
  assert.match(ics, /UID:AbCdEf123456-retrait@johanne-cie/);
  assert.equal((ics.match(/SEQUENCE:1/g) || []).length, 3);
  assert.equal((ics.match(/STATUS:CANCELLED/g) || []).length, 3);
  assert.ok(!ics.includes("BEGIN:VALARM"));
});

test("retrait avec heure : TZID Europe/Paris, rappel 8h le jour même", () => {
  const evs = computeOrderEvents(order({ heureRetrait: "15:00" }), products, cfg, TODAY);
  const ics = buildCalendar({ events: evs, now });
  assert.match(ics, /DTSTART;TZID=Europe\/Paris:20261214T150000\r\nDTEND;TZID=Europe\/Paris:20261214T153000/);
  assert.match(ics, /TRIGGER;RELATED=START:-PT7H/);
});
