from html.parser import HTMLParser
from pathlib import Path
import re

root = Path(__file__).parent
html = (root / "index.html").read_text(encoding="utf-8")
css = (root / "style.css").read_text(encoding="utf-8")
js = (root / "app.js").read_text(encoding="utf-8")

class PageParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = set()
        self.refs = []
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            self.ids.add(attrs["id"])
        if tag == "script" and attrs.get("src"):
            self.refs.append(attrs["src"])
        if tag == "link" and attrs.get("rel") == "stylesheet":
            self.refs.append(attrs.get("href", ""))

parser = PageParser()
parser.feed(html)
assert {"task", "copy", "clear", "feedback"}.issubset(parser.ids), "Missing required task controls"
assert "./app.js" in parser.refs, "JavaScript file is not linked"
assert "./style.css" in parser.refs, "Stylesheet is not linked"
assert 'dir="rtl"' in html and 'lang="ar"' in html, "Arabic RTL document metadata missing"
assert "addEventListener" in js and "clipboard.writeText" in js, "Task copy interaction missing"
assert "var(--gold)" in css, "Expected theme token missing"
assert not re.search(r"(gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,})", html + css + js), "Possible hard-coded credential detected"
print("PASS: control-room HTML structure, asset links, RTL metadata, interactions, theme, and credential scan")
