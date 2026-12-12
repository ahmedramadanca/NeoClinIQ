"""Send changes to canonical public sitemap pages after their HTML is live."""

import json
import re
import subprocess
import sys
import time
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from urllib.robotparser import RobotFileParser
import xml.etree.ElementTree as ET


class RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class PageHead(HTMLParser):
    def __init__(self):
        super().__init__()
        self.canonicals = []
        self.noindex = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "link" and "canonical" in (attrs.get("rel") or "").lower().split():
            self.canonicals.append(attrs.get("href"))
        if tag == "meta" and (attrs.get("name") or "").lower() in {"robots", "bingbot"}:
            directives = re.split(r"[,\s]+", (attrs.get("content") or "").lower())
            self.noindex |= any(value in {"noindex", "none"} for value in directives)


def git(*args):
    return subprocess.check_output(["git", *args])


def fetch(url):
    request = Request(url, headers={"User-Agent": "GitHub-Pages-IndexNow", "Cache-Control": "no-cache"})
    return build_opener(RejectRedirects()).open(request, timeout=15)


def sitemap_urls(content):
    root = ET.fromstring(content)
    return {loc.text for loc in root.findall("{*}url/{*}loc") if loc.text}


def candidate_pages(before, after, origin):
    changed = {
        name.decode()
        for name in git("diff", "--name-only", "-z", "--diff-filter=AM", before, after).split(b"\0")
        if name
    }
    candidates = {}
    for url in sorted(sitemap_urls(git("show", f"{after}:sitemap.xml"))):
        parts = urlsplit(url)
        if f"{parts.scheme}://{parts.netloc}" != origin or parts.query or parts.fragment:
            continue
        path = parts.path.lstrip("/")
        if parts.path.endswith("/"):
            path += "index.html"
        if path not in changed or not path.endswith(".html"):
            continue
        body = git("show", f"{after}:{path}")
        page = PageHead()
        page.feed(body.decode("utf-8"))
        if page.canonicals == [url] and not page.noindex:
            candidates[url] = body
    return candidates


def verify_live(origin, key, pages):
    with fetch(f"{origin}/{key}.txt") as response:
        if response.status != 200 or response.headers.get_content_type() != "text/plain" or response.read() != key.encode():
            raise ValueError("Unexpected production verification token response")
    with fetch(f"{origin}/robots.txt") as response:
        robots = RobotFileParser()
        robots.parse(response.read().decode().splitlines())
        robots.modified()
    if not robots.can_fetch("bingbot", f"{origin}/{key}.txt"):
        raise ValueError("The verification token is blocked by robots.txt")
    with fetch(f"{origin}/sitemap.xml") as response:
        public_urls = sitemap_urls(response.read())
    unmatched = []
    for url, expected in pages.items():
        if url not in public_urls or not robots.can_fetch("bingbot", url):
            unmatched.append(url)
            continue
        try:
            with fetch(url) as response:
                directives = re.split(r"[,\s]+", ",".join(response.headers.get_all("X-Robots-Tag", [])).lower())
                if response.status != 200 or response.headers.get_content_type() != "text/html" or any(d in {"noindex", "none"} for d in directives) or response.read() != expected:
                    unmatched.append(url)
        except OSError:
            unmatched.append(url)
    return unmatched


def main(before, after, key):
    if not re.fullmatch(r"[a-f0-9]{32}", key):
        raise ValueError("Invalid IndexNow verification token")
    host = Path("CNAME").read_text().strip()
    origin = f"https://{host}"
    pages = candidate_pages(before, after, origin)
    if not pages:
        print("No changed, public canonical HTML in the sitemap.")
        return
    for attempt in range(13):
        try:
            remaining = verify_live(origin, key, pages)
            if not remaining:
                break
            print("Waiting for production:", ", ".join(remaining), flush=True)
        except (OSError, ValueError, ET.ParseError) as error:
            print(f"Waiting for production: {error}", flush=True)
        if attempt == 12:
            raise SystemExit("Production did not match the changed pages. IndexNow was not notified.")
        time.sleep(30)

    payload = {"host": host, "key": key, "keyLocation": f"{origin}/{key}.txt", "urlList": list(pages)}
    request = Request("https://api.indexnow.org/indexnow", data=json.dumps(payload).encode(),
                      headers={"Content-Type": "application/json; charset=utf-8"})
    with build_opener(RejectRedirects()).open(request, timeout=30) as response:
        if response.status == 202:
            print("IndexNow accepted the submission. Verification is pending with IndexNow.")
        elif response.status == 200:
            print("IndexNow accepted the submission.")
        else:
            raise SystemExit(f"Unexpected IndexNow status {response.status}")
        print(*pages, sep="\n")


if __name__ == "__main__":
    main(*sys.argv[1:])
