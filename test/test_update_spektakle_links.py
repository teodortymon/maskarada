"""Regression tests for scripts/update_spektakle_links.py (the Biletomat
ticket-link refresh behind the "Update Biletomat ticket links" GitHub Action).

Run with `mise run test`.
"""

import importlib.util
import unittest
from datetime import date
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / 'scripts' / 'update_spektakle_links.py'
spec = importlib.util.spec_from_file_location('update_spektakle_links', SCRIPT)
links = importlib.util.module_from_spec(spec)
spec.loader.exec_module(links)

# The Biletomat events of 18.12.2026 that produced PR #93 (Warsaw wall-clock).
EVENTS = [
    {'id': '366151', 'title': 'Elfy i magia świąt', 'date': '03.01.2027 12:00'},
    {'id': '366153', 'title': 'Śnieżny show', 'date': '10.01.2027 12:00'},
    {'id': '366152', 'title': 'Elfy i fabryka prezentów', 'date': '17.01.2027 12:00'},
    {'id': '366155', 'title': 'Królowa Myszy', 'date': '24.01.2027 12:00'},
    {'id': '366154', 'title': 'Śnieżny show', 'date': '31.01.2027 12:00'},
]

# _data/spektakle/styczen.yml as it was right before PR #93.
STYCZEN_BEFORE = """\
date: '2019-04-06T22:30:55.000+00:00'
title: Styczeń
repertuar:
  - tytul: Śnieżny show
    data: 2027-01-31T12:00:00.000Z
    link: '-'
  - tytul: Elfy i fabryka prezentów
    data: 2027-01-25T11:00:00.000Z
    link: '-'
  - tytul: Królowa Myszy
    data: 2027-01-24T12:00:00.000Z
    link: '-'
    manual_price: true
  - tytul: Elfy i fabryka prezentów
    data: 2027-01-17T00:00:00.000Z
    link: '-'
  - tytul: Śnieżny show
    data: 2027-01-10T12:00:00.000Z
    link: '-'
    manual_price: true
  - tytul: Elfy i magia świąt
    data: 2027-01-03T12:00:00.000Z
    link: '-'
"""

TODAY = date(2026, 12, 18)


def run(text, events=EVENTS):
    lines, report = links.update_yaml_lines(text.splitlines(keepends=True), events, today=TODAY)
    return ''.join(lines), report


class ManualPriceEntries(unittest.TestCase):
    """Bug: PR #93 wrote Biletomat URLs into manual_price entries, whose `link`
    is free text printed verbatim — visitors saw a bare URL, not a buy button."""

    def test_manual_price_links_are_left_alone(self):
        out, report = run(STYCZEN_BEFORE)
        self.assertNotIn('366153', out)
        self.assertNotIn('366155', out)
        self.assertEqual(len(report['skipped']), 2)

    def test_manual_price_free_text_is_not_overwritten(self):
        text = """\
repertuar:
  - tytul: Śnieżny show
    data: 2027-01-10T12:00:00.000Z
    link: 'Bilety w kasie teatru: 50 zł'
    manual_price: true
"""
        out, _ = run(text)
        self.assertEqual(out, text)

    def test_manual_price_before_link_is_still_detected(self):
        text = """\
repertuar:
  - tytul: Śnieżny show
    manual_price: true
    data: 2027-01-10T12:00:00.000Z
    link: '-'
"""
        out, _ = run(text)
        self.assertEqual(out, text)


class Matching(unittest.TestCase):
    def test_regular_entries_get_their_own_event(self):
        out, report = run(STYCZEN_BEFORE)
        self.assertIn("data: 2027-01-31T12:00:00.000Z\n    link: 'https://biletomat.pl/embedded/rezerwacja/366154'", out)
        self.assertIn("data: 2027-01-03T12:00:00.000Z\n    link: 'https://biletomat.pl/embedded/rezerwacja/366151'", out)
        self.assertEqual(len(report['updated']), 2)

    def test_wrong_time_is_reported_not_silently_missed(self):
        """Bug: 17.01 was saved at 00:00 (no time picked in the CMS). Biletomat
        has the show at 12:00; the refresh silently skipped it, leaving
        'Bilety online wkrótce' and a 00:00 time on the site."""
        out, report = run(STYCZEN_BEFORE)
        self.assertIn("data: 2027-01-17T00:00:00.000Z\n    link: '-'", out)
        self.assertEqual(len(report['mismatch']), 1)
        self.assertIn('17.01.2027 00:00', report['mismatch'][0])
        self.assertIn('12:00 (ID 366152)', report['mismatch'][0])

    def test_weekday_and_past_shows_are_not_reported_missing(self):
        out, report = run(STYCZEN_BEFORE)
        # 25.01.2027 is a Monday: phone-only group booking on the site.
        self.assertEqual(report['missing'], [])
        past = """\
repertuar:
  - tytul: Elfy i magia świąt
    data: 2026-12-13T12:00:00.000Z
    link: '-'
"""
        _, report = run(past)
        self.assertEqual(report['missing'], [])

    def test_upcoming_weekend_without_event_is_reported_missing(self):
        text = """\
repertuar:
  - tytul: Calineczka
    data: 2027-01-09T12:00:00.000Z
    link: '-'
"""
        _, report = run(text)
        self.assertEqual(len(report['missing']), 1)

    def test_wrong_existing_link_is_corrected(self):
        text = """\
repertuar:
  - tytul: Śnieżny show
    data: 2027-01-31T12:00:00.000Z
    link: 'https://biletomat.pl/embedded/rezerwacja/1'
"""
        out, report = run(text)
        self.assertIn('rezerwacja/366154', out)
        self.assertEqual(len(report['fixed']), 1)


class Report(unittest.TestCase):
    def test_markdown_report_lists_problems_for_the_pr_body(self):
        _, report = run(STYCZEN_BEFORE)
        md = links.render_markdown_report([('styczen.yml', report)])
        self.assertIn('different time', md)
        self.assertIn('manual_price', md)
        self.assertIn('Królowa Myszy @ 24.01.2027 12:00', md)


if __name__ == '__main__':
    unittest.main()
