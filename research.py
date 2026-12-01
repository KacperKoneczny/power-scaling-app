"""Wiki lookups: finds a fighter on VS Battles Wiki or Wikipedia, so the AI gets real facts.

main.py calls look_up(name) for each fighter before a new fight. Both wikis have free MediaWiki
APIs with no key. To try a lookup from the terminal:
    python research.py "Saitama"
"""
import html
import logging
import re
import time
from urllib.parse import quote

import requests

log = logging.getLogger(__name__)

VS_BATTLES = {
    "site": "VS Battles Wiki",
    "api": "https://vsbattles.fandom.com/api.php",
    "page": "https://vsbattles.fandom.com/wiki/",
}
WIKIPEDIA = {
    "site": "Wikipedia",
    "api": "https://en.wikipedia.org/w/api.php",
    "page": "https://en.wikipedia.org/wiki/",
}
# Wikipedia asks API users for a User-Agent that says who they are and how to reach them.
USER_AGENT = (
    "PowerScalingApp/1.0 (local hobby project; https://github.com/KacperKoneczny/power-scaling-app)"
)
TIMEOUT = (4, 8)  # (connect, read) seconds for each wiki request.
MAX_LOOKUP_SECONDS = 20  # Longest one fighter's lookup may take before giving up.
MAX_RESPONSE_BYTES = 5_000_000  # The longest VS Battles pages are about 0.5 MB of wikitext.
MAX_NOTE_CHARS = 3500  # Most text sent to the AI for one fighter.
SUMMARY_CHARS = 700
WIKIPEDIA_CHARS = 2500
MAX_DROPPED_WORD_NAMES = 5  # Longer names don't get leading words dropped.
NON_CANON = "Category:Non-Canon Characters"  # VS Battles' category for non-canon versions.

# VS Battles profile fields in order of importance, with the most characters kept from each.
# When the note runs out of room, the fields at the end are left out.
PROFILE_FIELDS = (
    ("Tier", 250),
    ("Key", 250),
    ("Classification", 200),
    ("Attack Potency", 400),
    ("Speed", 300),
    ("Durability", 350),
    ("Striking Strength", 200),
    ("Lifting Strength", 200),
    ("Intelligence", 250),
    ("Weaknesses", 450),
    ("Powers and Abilities", 900),
    ("Standard Equipment", 250),
    ("Range", 200),
    ("Stamina", 150),
)
# Fields whose (bracketed explanations) are dropped. They are long calculations and arguments,
# and dropping them leaves room for every version's rating.
SHORTEN_FIELDS = {
    "Tier", "Attack Potency", "Speed", "Durability", "Striking Strength", "Lifting Strength",
    "Intelligence", "Powers and Abilities", "Range", "Stamina",
}


class WikiError(Exception):
    """A wiki couldn't be reached or sent something unreadable."""


# ---------- Looking up a name ----------

def look_up(name):
    """The best wiki page for a fighter.

    Returns (note, complete). note is None when no page was found, or a dict with "site",
    "title", "url" and "text" (the facts for the AI). complete is False when a wiki failed along
    the way, so a better page may have been missed and the answer shouldn't be saved.
    """
    name = " ".join(name.split())
    lower = name.casefold()
    article = next((a for a in ("a ", "an ", "the ") if lower.startswith(a)), None)
    bare = name[len(article):].strip() if article else name

    if article in ("a ", "an "):
        # "a rock" means the thing, not the Soul Calibur character VS Battles has called Rock,
        # so Wikipedia goes first and VS Battles is only asked about the name as typed.
        steps = [(find_on_wikipedia, bare), (find_on_vs_battles, name)]
    elif article == "the ":
        steps = [(find_on_vs_battles, name), (find_on_vs_battles, bare),
                 (find_on_wikipedia, name)]
    else:
        steps = [(find_on_vs_battles, name), (find_on_wikipedia, name)]

    deadline = time.monotonic() + MAX_LOOKUP_SECONDS
    complete = True
    with requests.Session() as session:
        session.headers["User-Agent"] = USER_AGENT
        for find, query in steps:
            if not query:
                continue
            try:
                note = find(session, query, deadline)
            except WikiError as exc:
                log.warning("Wiki lookup for %r failed: %s", query, exc)
                complete = False
                continue
            if note:
                return note, complete
    return None, complete


def find_on_vs_battles(session, name, deadline):
    """A note from the VS Battles page called name, or None."""
    page = vs_page(session, name, deadline)
    if page is None:
        title = search_exact_title(session, VS_BATTLES, name, deadline)
        page = vs_page(session, title, deadline) if title else None
    if page is None:
        return None
    if page["disambiguation"]:
        title = pick_version(session, page, deadline)
        page = vs_page(session, title, deadline) if title else None
        if page is None or page["disambiguation"]:
            return None
    text = vs_note(page["wikitext"])
    if not text:
        return None
    return make_note(VS_BATTLES, page["title"], text)


def find_on_wikipedia(session, name, deadline):
    """A note from the Wikipedia page called name, or None.

    If there's no page, leading words are dropped one at a time, so "really angry badger" finds
    "Badger". That only happens for short names, so a long sentence doesn't end up as one word.
    """
    words = name.split()
    tries = range(len(words)) if len(words) <= MAX_DROPPED_WORD_NAMES else range(1)
    for start in tries:
        query = " ".join(words[start:])
        page = wikipedia_page(session, query, deadline)
        if page is None and start == 0:
            title = search_exact_title(session, WIKIPEDIA, query, deadline)
            page = wikipedia_page(session, title, deadline) if title else None
        if page is not None:
            title, extract = page
            text = clean_text(extract, WIKIPEDIA_CHARS)
            return make_note(WIKIPEDIA, title, text) if text else None
    return None


def make_note(wiki, title, text):
    note_text = _cap(f"Page: {title} ({wiki['site']})\n{text}", MAX_NOTE_CHARS)
    return {"site": wiki["site"], "title": title, "url": page_url(wiki, title), "text": note_text}


def page_url(wiki, title):
    """The page's address, built from the title. The wiki's own text is never used as a link."""
    return wiki["page"] + quote(title.replace(" ", "_"), safe="()_,'-.!~:/")


# ---------- Wiki API calls ----------

def call_api(session, wiki, deadline, **params):
    """One MediaWiki API request. Returns the JSON object, or raises WikiError."""
    if time.monotonic() > deadline:
        raise WikiError(f"no answer within {MAX_LOOKUP_SECONDS} seconds")
    params.update(format="json", formatversion=2)
    try:
        resp = session.get(wiki["api"], params=params, timeout=TIMEOUT)
    except requests.RequestException as exc:
        raise WikiError(f"{wiki['site']}: {type(exc).__name__}")
    if resp.status_code != 200:
        raise WikiError(f"{wiki['site']}: HTTP {resp.status_code}")
    if len(resp.content) > MAX_RESPONSE_BYTES:
        raise WikiError(f"{wiki['site']}: reply too big")
    try:
        data = resp.json()
    except ValueError:
        raise WikiError(f"{wiki['site']}: invalid JSON")
    if not isinstance(data, dict):
        raise WikiError(f"{wiki['site']}: unexpected reply")
    return data


def vs_page(session, title, deadline):
    """The VS Battles page called title, following redirects, or None if there isn't one.
    Returns a dict with "title", "wikitext" and "disambiguation"."""
    data = call_api(session, VS_BATTLES, deadline, action="parse", page=title, redirects=1,
                    prop="wikitext|categories")
    if "error" in data:
        code = data["error"].get("code") if isinstance(data["error"], dict) else None
        if code in ("missingtitle", "invalidtitle"):
            return None
        raise WikiError(f"VS Battles Wiki: API error {code}")
    page = data.get("parse")
    if not isinstance(page, dict) or not isinstance(page.get("wikitext"), str):
        raise WikiError("VS Battles Wiki: no page text")
    categories = {c.get("category") for c in page.get("categories") or [] if isinstance(c, dict)}
    wikitext = page["wikitext"]
    return {
        "title": str(page.get("title") or title),
        "wikitext": wikitext,
        "disambiguation": ("Disambiguations" in categories
                           or wikitext.lstrip().lower().startswith("{{disambig")),
    }


def wikipedia_page(session, title, deadline):
    """(title, intro text) for the Wikipedia page called title, or None if there isn't one or
    it's a disambiguation page."""
    data = call_api(session, WIKIPEDIA, deadline, action="query", titles=title, redirects=1,
                    prop="extracts|pageprops", exintro=1, explaintext=1,
                    ppprop="disambiguation")
    pages = (data.get("query") or {}).get("pages") or []
    if not pages or not isinstance(pages[0], dict):
        return None
    page = pages[0]
    if page.get("missing") or page.get("invalid"):
        return None
    if "disambiguation" in (page.get("pageprops") or {}):
        return None
    extract = page.get("extract")
    if not isinstance(extract, str) or not extract.strip():
        return None
    return str(page.get("title") or title), extract


def search_exact_title(session, wiki, name, deadline):
    """A page title that matches name apart from capitals ("son goku" finds "Son Goku"), or
    None. Near matches are ignored: "goose" found the Untitled Goose Game goose that way."""
    data = call_api(session, wiki, deadline, action="query", list="search", srsearch=name,
                    srlimit=10, srprop="")
    results = (data.get("query") or {}).get("search") or []
    wanted = name.casefold()
    for result in results:
        title = result.get("title") if isinstance(result, dict) else None
        if isinstance(title, str) and title.casefold() == wanted:
            return title
    return None


def pick_version(session, page, deadline):
    """The version a VS Battles disambiguation page should stand for: the longest linked page
    with the same name, as the most complete profile. "Superman" gives "Superman (Post-Crisis)".
    Pages the wiki marks as non-canon come last, so "Son Goku" doesn't give the Super Dragon
    Ball Heroes game version.
    """
    base = _base_title(page["title"]).casefold()
    titles = []
    for link in re.findall(r"\[\[([^\]|#]+)", page["wikitext"]):
        link = link.strip()
        if ":" in link or link in titles or _base_title(link).casefold() != base:
            continue
        titles.append(link)
    if not titles:
        return None
    data = call_api(session, VS_BATTLES, deadline, action="query", titles="|".join(titles[:50]),
                    prop="info|categories", clcategories=NON_CANON, cllimit="max")
    pages = (data.get("query") or {}).get("pages") or []
    ranked = [
        (not p.get("categories"), p.get("length") or 0, p["title"]) for p in pages
        if isinstance(p, dict) and not p.get("missing") and isinstance(p.get("title"), str)
    ]
    return max(ranked)[2] if ranked else None


def _base_title(title):
    """A title without its bracketed part: "Flash (CW)" gives "Flash"."""
    return title.split(" (", 1)[0].strip()


# ---------- Turning wikitext into notes ----------

KEEP_FIRST_PARAM = {"nihongo", "nihongo2", "ruby", "nowrap"}  # Templates that wrap a name.
TIER_TEMPLATE = re.compile(r"(?:Low |High )?\d{1,2}(?:-[A-C])?|Unknown|Varies|Varies \S+")
LABEL = re.compile(r"^[ \t]*'''([A-Za-z][A-Za-z &/-]{1,40}?):'''", re.M)
FIELD_END = re.compile(r"^[ \t]*(?:==|\{\||\||!)", re.M)
SUMMARY = re.compile(r"^==\s*Summary\s*==[ \t]*$(.*?)(?=^==)", re.M | re.S)


def vs_note(wikitext):
    """The summary and main profile fields from a VS Battles page, as plain text."""
    text = clean_wikitext(wikitext)
    parts = []
    summary = SUMMARY.search(text + "\n==")
    if summary:
        summary_text = clean_text(summary.group(1), SUMMARY_CHARS)
        if summary_text:
            parts.append(f"Summary: {summary_text}")

    fields = {}
    labels = list(LABEL.finditer(text))
    for i, match in enumerate(labels):
        label = match.group(1).strip().casefold()
        end = labels[i + 1].start() if i + 1 < len(labels) else len(text)
        value = text[match.end():end]
        stop = FIELD_END.search(value)  # A heading or table after the last field.
        fields.setdefault(label, value[:stop.start()] if stop else value)

    used = sum(len(p) + 1 for p in parts)
    for label, limit in PROFILE_FIELDS:
        value = fields.get(label.casefold())
        if value is None:
            continue
        if label in SHORTEN_FIELDS:
            value = drop_brackets(value)
        value = clean_text(value, limit)
        if not value:
            continue
        line = f"{label}: {value}"
        if used + len(line) + 1 > MAX_NOTE_CHARS - 100:  # Room for the "Page:" line.
            break
        parts.append(line)
        used += len(line) + 1
    return "\n".join(parts)


def clean_wikitext(text):
    """Wikitext with references, templates, files, links and HTML turned into plain text.
    Bold and italic quote marks are kept, because profile labels are found by them."""
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    text = re.sub(r"<ref[^>]*/>", "", text, flags=re.I)
    text = re.sub(r"<ref[^>]*>.*?</ref>", "", text, flags=re.I | re.S)
    text = text.replace("{{!}}", "|")
    text = _repeat(r"\{\{([^{}]*)\}\}", _template, text)  # Innermost templates first.
    # Leftovers from templates that couldn't be matched, e.g. one holding a stray brace.
    text = re.sub(r"\{\{\s*#tag:tabber\s*\|", "", text, flags=re.I)
    text = text.replace("{{", "").replace("}}", "")
    text = _repeat(r"\[\[([^\[\]]*)\]\]", _link, text)  # Innermost links first.
    text = re.sub(r"\[(?:https?:)?//[^\s\]]+\s+([^\]]*)\]", r"\1", text)  # [url text] → text
    text = re.sub(r"\[(?:https?:)?//[^\]]*\]", "", text)
    text = re.sub(r"</?tabber>", "\n", text, flags=re.I)
    text = re.sub(r"\|-\|\s*([^=\n|]{1,60})=", r"\n[\1] ", text)  # Tab names, e.g. [Post-Balding]
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"</?[A-Za-z][^>]*>", "", text)
    text = re.sub(r"^\s*(\{\||\|\}|\|-).*$", "", text, flags=re.M)  # Table markup lines.
    return html.unescape(text)


def _repeat(pattern, replace, text, times=30):
    for _ in range(times):
        new = re.sub(pattern, replace, text)
        if new == text:
            break
        text = new
    return text


def _template(match):
    name, _, params = match.group(1).partition("|")
    name = name.strip()
    if not params and TIER_TEMPLATE.fullmatch(name):
        return name  # Tier templates, e.g. {{5-A}}
    if name.lower().startswith("#tag:tabber"):
        return params
    if name.lower() in KEEP_FIRST_PARAM:
        return params.split("|", 1)[0]  # {{Nihongo|Saitama|サイタマ}} gives Saitama
    content = re.search(r"(?:^|\|)\s*Content\s*=", params)
    if content:
        return params[content.end():]  # Boxes, e.g. {{Border|...|Content=...}}
    return ""


def _link(match):
    target, _, label = match.group(1).partition("|")
    if target.strip().lower().startswith(("file:", "image:", "category:")):
        return ""
    return (label or target).strip()


def drop_brackets(text):
    """Text with every (bracketed part) removed. An unclosed bracket is left alone rather than
    losing everything after it."""
    text = _repeat(r"\([^()]*\)", "", text)  # Innermost brackets first.
    return re.sub(r"(?<!\S)\)|\s+\)\s*$", "", text)  # A stray ")" left by an unclosed "(".


def clean_text(text, limit):
    """Plain text on one line, without bold and italic marks, cut to limit characters."""
    text = re.sub(r"'{2,}", "", text)
    text = re.sub(r"\s+", " ", text)
    text = re.sub(r"\s+([,.;:])", r"\1", text)
    text = re.sub(r"(\|\s*){2,}", "| ", text).strip(" |")
    return _cap(text, limit)


def _cap(text, limit):
    if len(text) <= limit:
        return text
    return text[:limit - 1].rstrip() + "…"


if __name__ == "__main__":
    import sys

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    for arg in sys.argv[1:] or ["Saitama"]:
        found, ok = look_up(arg)
        print(f"=== {arg!r}{'' if ok else ' (a wiki failed)'}")
        print(f"{found['url']}\n{found['text']}\n" if found else "No page found.\n")
