import httpx

from app.connectors.website import PoliteFetcher, WebsiteResult, enrich_website, extract_from_html

HOME = """
<html><head><title>Acme Wealth | Mutual Fund Distributor in Pune</title></head><body>
<nav><a href="/contact-us">Contact</a> <a href="/about">About Us</a> <a href="https://facebook.com/acme">FB</a>
<a href="/blog/2019/post">Blog</a></nav>
<h1>Acme Wealth Advisors</h1>
<p>AMFI registered Mutual Fund Distributor, ARN-112233. We distribute Portfolio Management Services (PMS)
and Category III AIF products alongside SIP planning and insurance.</p>
<p>Rahul Deshmukh, Founder</p>
<footer>&copy; 2026 Acme Wealth. <img src="logo@2x.png"></footer>
<script>var x = "tracking@sentry.io";</script>
</body></html>
"""

CONTACT = """
<html><body><h2>Contact</h2>
<a href="mailto:hello@acmewealth.in">hello@acmewealth.in</a>
<p>Call: <a href="tel:+919822012345">+91 98220 12345</a> | Office: 020-25531234</p>
<p>Write to example@example.com for nothing.</p>
</body></html>
"""


def test_extract_from_html_pulls_published_details_only():
    res = WebsiteResult(start_url="https://acmewealth.in")
    links = extract_from_html(HOME, "https://acmewealth.in/", res)
    assert "https://acmewealth.in/contact-us" in links and "https://acmewealth.in/about" in links
    assert all("facebook" not in l for l in links)
    assert "ARN-112233" in res.arns
    assert {"Mutual Funds", "PMS", "AIF", "Insurance"} <= set(res.product_evidence)
    assert ("Rahul Deshmukh", "Founder") in [(n, d) for n, d, _ in res.persons]
    assert res.copyright_year == 2026
    assert "tracking@sentry.io" not in res.emails  # script content is stripped

    extract_from_html(CONTACT, "https://acmewealth.in/contact-us", res)
    assert "hello@acmewealth.in" in res.emails
    assert "example@example.com" not in res.emails
    assert "+919822012345" in res.phones and "+912025531234" in res.phones


def _transport(robots: str | None, pages: dict[str, str]):
    calls = []

    def handler(request: httpx.Request):
        calls.append(str(request.url))
        assert "NiveshaayDistributorResearchBot" in request.headers["user-agent"]
        if request.url.path == "/robots.txt":
            return httpx.Response(404) if robots is None else httpx.Response(200, text=robots)
        body = pages.get(request.url.path)
        if body is None:
            return httpx.Response(404)
        return httpx.Response(200, text=body, headers={"content-type": "text/html; charset=utf-8"})

    return httpx.MockTransport(handler), calls


def _fetcher(transport) -> PoliteFetcher:
    f = PoliteFetcher(httpx.Client(transport=transport, follow_redirects=True,
                                   headers={"User-Agent": "NiveshaayDistributorResearchBot/1.0 (test)"}))
    f.ua = "NiveshaayDistributorResearchBot/1.0 (test)"
    f.min_delay = 0
    return f


def test_crawler_respects_robots_disallow():
    transport, calls = _transport("User-agent: *\nDisallow: /", {"/": HOME})
    res = enrich_website("https://acmewealth.in", _fetcher(transport))
    assert res.blocked_by_robots and not res.reachable
    assert all(c.endswith("/robots.txt") for c in calls)


def test_crawler_skips_disallowed_subpages_and_follows_allowed():
    transport, calls = _transport("User-agent: *\nDisallow: /about", {"/": HOME, "/contact-us": CONTACT, "/about": "<p>secret</p>"})
    res = enrich_website("https://acmewealth.in", _fetcher(transport))
    assert res.reachable
    assert "hello@acmewealth.in" in res.emails
    assert not any(c.endswith("/about") for c in calls)


def test_unreachable_site_is_not_reported_as_robots_block():
    def handler(request: httpx.Request):
        raise httpx.ConnectError("dns failure", request=request)

    res = enrich_website("https://no-such-host.example", _fetcher(httpx.MockTransport(handler)))
    assert not res.blocked_by_robots and not res.reachable
    assert "unreachable" in res.error


def test_person_extraction_rejects_headings_and_line_spill():
    from app.connectors.website import extract_persons

    text = ("Charmi J. Shah\nCo-Founder\nHome\nServices\nMutual Fund Distributor\nNo Upfront Fees\nFounder\n"
            "Mr. Unmesh Deshmukh\nSeasoned professional\nMr. Unmesh Deshmukh, Director\nIn\nShrey Mehta\nCEO\n"
            "Our Partners\nConnect\nPartner\nbad \udd7a char")
    found = extract_persons(text)
    assert ("Charmi J. Shah", "Co-Founder") in found
    assert ("Shrey Mehta", "CEO") in found
    assert "Mr. Unmesh Deshmukh" in [n for n, _ in found]
    assert not any(n in ("No Upfront Fees", "Our Partners", "Home") or "\n" in n for n, _ in found)


def test_html_with_lone_surrogate_is_parsed():
    res = WebsiteResult(start_url="https://x.example")
    extract_from_html("<html><body><p>Mutual funds \udd7a ARN-55555</p></body></html>", "https://x.example/", res)
    assert "ARN-55555" in res.arns
    res.corpus.encode("utf-8")  # storable
