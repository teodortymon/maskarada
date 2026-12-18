#!/usr/bin/env python3
"""
Script to update spektakle YAML files with ticket links extracted from HTML export

This script extracts event data (ID, title, date) from a Biletomat HTML export and
updates ALL matching YAML month files with ticket booking URLs.

Usage:
    python3 scripts/update_spektakle_links.py

The script expects:
    - Events: _data/spektakle/new_events.json (from `mise run fetch-events`),
      or the legacy HTML export _data/spektakle/new_events_raw.html
    - YAML files: _data/spektakle/<month>.yml

Matching is by exact Warsaw wall-clock date/time plus a fuzzy title. Entries
with `manual_price: true` are never touched: their `link` holds free text that
the site prints verbatim. Same-day/different-time near misses are reported (not
auto-fixed) in _data/spektakle/link_update_report.md, which the GitHub Action
uses as the PR body.
"""

import json
import re
import unicodedata
from datetime import date, datetime
from pathlib import Path

DATA_DIR = Path('_data/spektakle')
EVENTS_FILE = DATA_DIR / 'new_events.json'
HTML_FILE = DATA_DIR / 'new_events_raw.html'  # legacy fallback (old Biletomat UI)
# Markdown summary of the run (gitignored); the GitHub Action uses it as the PR body.
REPORT_FILE = DATA_DIR / 'link_update_report.md'

# YAML files to skip (not month repertoire files)
SKIP_FILES = {'spektakle.yml'}


def extract_events_from_html(html_path):
    """Extract event ID, title, and date from HTML file"""
    with open(html_path, 'r', encoding='utf-8') as f:
        html_content = f.read()

    events = []

    event_pattern = r'href="#/events/(\d+)/update">([^<]+)</a>'
    date_pattern = r'class="ng-binding">(\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}) \(Warszawa\)'

    rows = html_content.split('ng-repeat-start="item in vm.events"')

    for row in rows[1:]:  # Skip first split (before first row)
        event_match = re.search(event_pattern, row, re.DOTALL)
        if not event_match:
            continue

        event_id = event_match.group(1)
        # Normalize whitespace: collapse newlines and multiple spaces to single space
        title = re.sub(r'\s+', ' ', event_match.group(2)).strip()

        date_match = re.search(date_pattern, row)
        if not date_match:
            continue

        date_str = date_match.group(1)

        events.append({
            'id': event_id,
            'title': title,
            'date': date_str  # Format: DD.MM.YYYY HH:MM
        })

    return events


def convert_yaml_date_to_html_format(yaml_date_str):
    """Convert YAML ISO date to HTML format (DD.MM.YYYY HH:MM)"""
    dt = datetime.fromisoformat(yaml_date_str.replace('Z', '+00:00'))
    return dt.strftime('%d.%m.%Y %H:%M')


def normalize_title(title):
    """Normalize a title for fuzzy comparison: lowercase, strip Polish
    diacritics, drop punctuation, collapse whitespace."""
    # Decompose accents (ą -> a + combining mark) and drop the marks.
    decomposed = unicodedata.normalize('NFKD', title)
    stripped = ''.join(c for c in decomposed if not unicodedata.combining(c))
    # ł has no decomposition, handle it (and its uppercase) explicitly.
    stripped = stripped.replace('ł', 'l').replace('Ł', 'L')
    lowered = stripped.lower()
    no_punct = re.sub(r'[^\w\s]', ' ', lowered)
    return re.sub(r'\s+', ' ', no_punct).strip()


def title_matches(yaml_title, biletomat_title):
    """A YAML title and a Biletomat title refer to the same play when, after
    normalization, one is a prefix/substring of the other. Biletomat often
    stores a shorter name (e.g. "Brzydkie Kaczątko") than the YAML repertoire
    ("Brzydkie Kaczątko czyli tupu tup")."""
    a = normalize_title(yaml_title)
    b = normalize_title(biletomat_title)
    if not a or not b:
        return False
    return a == b or a.startswith(b) or b.startswith(a) or a in b or b in a


ENTRY_START_RE = re.compile(r'^(\s*)-\s+([A-Za-z_]+):\s*(.*)$')
KEY_RE = re.compile(r'^(\s*)([A-Za-z_]+):\s*(.*)$')


def _unquote(value):
    return value.strip().strip("'\"")


def parse_repertuar_entries(yaml_lines):
    """Group the YAML lines into repertuar list entries.

    Returns a list of dicts: {'fields': {key: (line_index, indent, raw_value)}}.
    Keys may come in any order (Tina writes tytul/data/link/manual_price, but an
    editor or another tool may not), so an entry is read as a whole block instead
    of assuming `data` and `link` sit on the two lines after `tytul`.
    """
    entries = []
    current = None
    item_indent = None
    for idx, line in enumerate(yaml_lines):
        if not line.strip():
            continue
        start = ENTRY_START_RE.match(line)
        if start:
            current = {'fields': {}}
            entries.append(current)
            item_indent = len(start.group(1)) + 2
            current['fields'][start.group(2)] = (idx, ' ' * item_indent, start.group(3))
            continue
        key = KEY_RE.match(line)
        if current is not None and key and len(key.group(1)) == item_indent:
            current['fields'][key.group(2)] = (idx, key.group(1), key.group(3))
        else:
            current = None  # left the list item (e.g. a new top-level key)
    return entries


def update_yaml_lines(yaml_lines, events, today=None):
    """Fill / correct Biletomat ticket links in one month file's lines.

    Returns (new_lines, report) where report is a dict of lists:
      updated  - '-' replaced by a matching Biletomat link
      fixed    - a wrong Biletomat link replaced by the matching one
      skipped  - manual_price entries left alone (their `link` is free text)
      mismatch - same play on the same day in Biletomat, but at another time
      missing  - no Biletomat event for this play and day (only upcoming
                 weekend shows: the site renders weekday rows as phone-only
                 group bookings, so they never need a link)
    """
    yaml_lines = list(yaml_lines)
    report = {k: [] for k in ('updated', 'fixed', 'skipped', 'mismatch', 'missing')}

    # Index events by their exact date/time. Each Biletomat event ID is one
    # specific performance, so the date is a near-unique key; the title is
    # matched fuzzily (see title_matches) because Biletomat often stores a
    # shorter name than the YAML repertoire.
    events_by_date = {}
    events_by_day = {}
    for event in events:
        events_by_date.setdefault(event['date'], []).append(event)
        events_by_day.setdefault(event['date'].split(' ')[0], []).append(event)

    for entry in parse_repertuar_entries(yaml_lines):
        fields = entry['fields']
        if not {'tytul', 'data', 'link'} <= fields.keys():
            continue
        title = _unquote(fields['tytul'][2])
        try:
            html_date = convert_yaml_date_to_html_format(_unquote(fields['data'][2]))
        except ValueError:
            continue
        link_idx, indent, raw_link = fields['link']
        current_link = _unquote(raw_link)
        label = f"{title} @ {html_date}"

        # manual_price entries use `link` as a hand-written description shown
        # verbatim on the site ("Link do e-wejściówek / opis"). Writing a URL
        # there prints the bare URL to visitors instead of a buy button, so the
        # refresh must never touch them.
        if _unquote(fields.get('manual_price', (0, '', 'false'))[2]).lower() == 'true':
            if any(title_matches(title, e['title']) for e in events_by_date.get(html_date, [])):
                report['skipped'].append(f"{label} — manual_price set, link left as is")
            continue

        event_id = next((e['id'] for e in events_by_date.get(html_date, [])
                         if title_matches(title, e['title'])), None)

        if event_id is None:
            if current_link != '-':
                continue
            show_day = datetime.strptime(html_date, '%d.%m.%Y %H:%M').date()
            if (today and show_day < today) or show_day.weekday() < 5:
                continue
            same_day = [e for e in events_by_day.get(html_date.split(' ')[0], [])
                        if title_matches(title, e['title'])]
            if same_day:
                times = ', '.join(f"{e['date'].split(' ')[1]} (ID {e['id']})" for e in same_day)
                report['mismatch'].append(
                    f"{label} — Biletomat has this play that day at {times}; "
                    f"fix the time in the CMS")
            else:
                report['missing'].append(f"{label} — no match in Biletomat")
            continue

        new_link = f'https://biletomat.pl/embedded/rezerwacja/{event_id}'
        if current_link == new_link:
            continue
        if current_link == '-':
            report['updated'].append(f"{label} -> ID {event_id}")
        else:
            report['fixed'].append(f"{label} -> ID {event_id} (was {current_link})")
        yaml_lines[link_idx] = f"{indent}link: '{new_link}'\n"

    return yaml_lines, report


def update_yaml_with_links(yaml_path, events):
    """Update one YAML month file in place. Returns its report (see update_yaml_lines)."""
    with open(yaml_path, 'r', encoding='utf-8') as f:
        yaml_lines = f.readlines()

    new_lines, report = update_yaml_lines(yaml_lines, events, today=date.today())

    if new_lines != yaml_lines:
        with open(yaml_path, 'w', encoding='utf-8') as f:
            f.writelines(new_lines)

    return report


def load_events():
    """Load events from new_events.json (produced by fetch_biletomat_events.py),
    falling back to the legacy HTML export if the JSON is not present."""
    if EVENTS_FILE.exists():
        print(f"Reading {EVENTS_FILE}...")
        events = json.loads(EVENTS_FILE.read_text(encoding='utf-8'))
        if not events:
            print("No events in JSON. Run `mise run fetch-events` to refresh it.")
            exit(1)
        return events

    if HTML_FILE.exists():
        print(f"Reading {HTML_FILE} (legacy)...")
        events = extract_events_from_html(HTML_FILE)
        if not events:
            print("No events found in HTML. Check if the file format changed.")
            exit(1)
        return events

    print(f"Error: no events source found ({EVENTS_FILE} or {HTML_FILE}).")
    print("Run `mise run fetch-events` to log into Biletomat and fetch them.")
    exit(1)


REPORT_SECTIONS = [
    ('updated', 'Links added'),
    ('fixed', 'Links corrected'),
    ('mismatch', 'Needs attention: same play that day in Biletomat, different time (link NOT set)'),
    ('missing', 'No Biletomat event (link stays "-")'),
    ('skipped', 'Skipped: manual_price entries (their link field is shown verbatim as text)'),
]


def render_markdown_report(per_file):
    """Markdown summary for the automated PR body, so a reviewer sees what the
    refresh could not match instead of a generic 'review the diff' note."""
    out = ['Automated ticket-link refresh from Biletomat (triggered manually).', '',
           'Only `_data/spektakle/*.yml` files are changed. Review the diff and the',
           'notes below before merging.', '']
    for key, heading in REPORT_SECTIONS:
        rows = [(name, msg) for name, report in per_file for msg in report[key]]
        if not rows:
            continue
        out.append(f'### {heading}')
        out.extend(f'- `{name}`: {msg}' for name, msg in rows)
        out.append('')
    return '\n'.join(out)


def main():
    events = load_events()

    print(f"Found {len(events)} events in Biletomat:\n")
    for event in events:
        print(f"  {event['date']} — {event['title']} (ID: {event['id']})")

    print()

    per_file = []
    for yaml_path in sorted(DATA_DIR.glob('*.yml')):
        if yaml_path.name in SKIP_FILES:
            continue
        report = update_yaml_with_links(yaml_path, events)
        per_file.append((yaml_path.name, report))
        if any(report.values()):
            print(f"[{yaml_path.name}]")
            for key, heading in REPORT_SECTIONS:
                for msg in report[key]:
                    print(f"  {key:8} {msg}")

    totals = {key: sum(len(r[key]) for _, r in per_file) for key, _ in REPORT_SECTIONS}
    print("\n=== Summary ===")
    print("  ".join(f"{k}: {v}" for k, v in totals.items()))

    REPORT_FILE.write_text(render_markdown_report(per_file), encoding='utf-8')
    print(f"Wrote {REPORT_FILE}")

    if totals['updated'] + totals['fixed'] > 0:
        print("\nReview changes: git diff _data/spektakle/")


if __name__ == '__main__':
    main()
