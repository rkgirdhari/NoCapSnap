#!/usr/bin/env python3
"""Replace only CapSnap's HTTPS root location; emit a candidate, never write nginx files."""
import re
import sys
from pathlib import Path

BEGIN = "    # BEGIN CapSnap web shell"
END = "    # END CapSnap web shell"


def fail(message):
    raise ValueError(message)


def blocks(text):
    """Locate braces without interpreting braces in quoted strings or comments."""
    stack = []
    result = []
    quote = None
    comment = False
    escape = False
    statement_start = 0
    for i, char in enumerate(text):
        if comment:
            if char == "\n":
                comment = False
            continue
        if escape:
            escape = False
            continue
        if char == "\\":
            escape = True
            continue
        if quote:
            if char == quote:
                quote = None
            continue
        if char in "\"'":
            quote = char
        elif char == "#":
            comment = True
        elif char == "{":
            # Headers may be preceded by comments; strip only comment-only lines.
            header = re.sub(r"(?m)^\s*#.*$", "", text[statement_start:i]).strip()
            stack.append((statement_start, i, header, len(stack)))
            statement_start = i + 1
        elif char == "}":
            if not stack:
                fail("unbalanced nginx braces")
            start, opening, header, depth = stack.pop()
            result.append((start, opening, i + 1, header, depth))
            statement_start = i + 1
        elif char == ";":
            statement_start = i + 1
    if stack or quote:
        fail("unbalanced nginx braces or quotes")
    return result


def environment(path):
    # Do not source a privileged settings file as shell code.
    values = {}
    for line in Path(path).read_text().splitlines():
        match = re.match(r"^(CAPSNAP_[A-Z_]+)=(.*)$", line)
        if match:
            value = match[2].strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            values[match[1]] = value
    return values


def render(site, web_root, env_file, domain, template):
    values = environment(env_file)
    if values.get("CAPSNAP_PUBLIC_BASE_URL", "").rstrip("/") != f"https://{domain}":
        fail("domain must match CAPSNAP_PUBLIC_BASE_URL; guest base URL will not be changed")
    bind = values.get("CAPSNAP_BIND", "")
    if not re.fullmatch(r"(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]{1,5}", bind):
        fail("CAPSNAP_BIND must be an explicit loopback address and port")
    if not 1 <= int(bind.rsplit(":", 1)[1]) <= 65535:
        fail("CAPSNAP_BIND port is invalid")
    if not re.fullmatch(r"/[A-Za-z0-9_./-]+", web_root):
        fail("unsafe web-current path")
    text = Path(site).read_text()
    found = []
    for block in blocks(text):
        _, opening, end, header, depth = block
        if header != "server" or depth != 0:
            continue
        body = text[opening + 1:end - 1]
        names = re.findall(r"(?m)^\s*server_name\s+([^;]+);", body)
        if any(domain in namespec.split() for namespec in names) and re.search(
            r"(?m)^\s*listen\s+[^;]*\bssl\b", body
        ):
            found.append(block)
    if len(found) != 1:
        fail("expected exactly one HTTPS CapSnap server for the configured domain")
    _, opening, end, _, _ = found[0]
    body = text[opening + 1:end - 1]
    marked = BEGIN in body or END in body
    if marked:
        if body.count(BEGIN) != 1 or body.count(END) != 1:
            fail("ambiguous shell markers")
        start = body.index(BEGIN)
        stop = body.index(END) + len(END)
        if stop <= start:
            fail("invalid shell marker order")
        proxy_header = "location ^~ /api/"
    else:
        proxy_header = "location /"
    locations = [b for b in blocks(body) if b[3] == proxy_header and b[4] == 0]
    if len(locations) != 1:
        fail(f"expected exactly one {proxy_header} block; refusing an unfamiliar site")
    loc_start, loc_open, loc_end, _, _ = locations[0]
    proxy = body[loc_open + 1:loc_end - 1]
    if len(re.findall(r"\bproxy_pass\s+http://[^;]+;", proxy)) != 1:
        fail("expected exactly one HTTP proxy_pass in the existing Rust location")
    if "{" in proxy or "}" in proxy:
        fail("nested directives in the Rust location require manual review")
    proxy = re.sub(r"\bproxy_pass\s+http://[^;]+;", f"proxy_pass http://{bind};", proxy)
    proxy = "\n".join("        " + line.strip() for line in proxy.splitlines() if line.strip())
    # Preserve server-level headers in static locations: nginx add_header inheritance
    # is disabled when a location supplies its own headers (including Cache-Control).
    outside = body[:start] + body[stop:] if marked else body[:loc_start] + body[loc_end:]
    inherited = re.findall(r"(?m)^\s*(add_header\s+[^;]+;)", outside)
    inherited = [line for line in inherited if not re.match(r"add_header\s+(?:Cache-Control|Content-Security-Policy)\b", line, re.I)]
    common = [*inherited,
              'add_header X-Content-Type-Options "nosniff" always;',
              'add_header Referrer-Policy "no-referrer" always;',
              'add_header Permissions-Policy "camera=(self), microphone=(), geolocation=()" always;',
              'add_header Content-Security-Policy "default-src \'self\'; script-src \'self\' \'unsafe-inline\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data: blob:; connect-src \'self\'; font-src \'self\'; object-src \'none\'; base-uri \'self\'; frame-ancestors \'none\'; form-action \'self\'" always;']
    html = common + ['add_header Cache-Control "no-cache" always;']
    rendered = Path(template).read_text().rstrip("\n")
    for key, value in {
        "@WEB_ROOT@": web_root,
        "@PROXY@": proxy,
        "@HTML_HEADERS@": "\n".join("        " + line for line in html),
        "@ASSET_HEADERS@": "\n".join("        " + line for line in common),
    }.items():
        rendered = rendered.replace(key, value)
    if not marked:
        start, stop = loc_start, loc_end
        # Remove preceding whitespace but not the comment/header of the TLS server.
        while start < loc_open and body[start].isspace():
            start += 1
        line_start = body.rfind("\n", 0, start) + 1
        if not body[line_start:start].strip():
            start = line_start
    new_body = body[:start] + rendered + body[stop:]
    return text[:opening + 1] + new_body + text[end - 1:]


if __name__ == "__main__":
    if len(sys.argv) != 6:
        sys.exit("usage: render-web-site.py SITE WEB_CURRENT ENV_FILE DOMAIN TEMPLATE")
    try:
        print(render(*sys.argv[1:]), end="")
    except (ValueError, OSError) as error:
        sys.exit(f"render-web-site: {error}")
