"""Draws the architecture once and writes it twice: architecture.svg to read, architecture.drawio to edit (diagrams.net)."""
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

W, H = 1224, 800
# id: (x, y, width, height, title, note, colour)
ZONES = {
    "z_net": (10, 40, 170, 190, "Internet", "#fdf3e3"),
    "z_dmz": (258, 40, 170, 190, "DMZ: supplier-facing edge", "#fde9e4"),
    "z_office": (10, 290, 170, 330, "Client office network", "#eaf4ea"),
    "z_int": (258, 290, 170, 150, "Internal edge", "#eaf4ea"),
    "z_app": (506, 40, 170, 740, "Application network", "#e6effa"),
    "z_data": (796, 40, 170, 250, "Data network", "#efeafa"),
    "z_doc": (796, 330, 170, 310, "Document network, sealed", "#efeafa"),
    "z_sys": (1044, 40, 170, 740, "Client systems", "#eaf4ea"),
}
NODES = {
    "sup": (20, 90, 150, 80, "Supplier browser", ["React, 3D viewer", "own account + MFA"]),
    "edge": (268, 90, 150, 80, "Edge proxy (2)", ["nginx: TLS, rate limits,", "upload size, request rules"]),
    "staff": (20, 330, 150, 70, "Staff browser", ["the same React build"]),
    "idp": (20, 510, 150, 70, "Identity provider", ["staff sign-in and groups"]),
    "inproxy": (268, 330, 150, 70, "Internal proxy (2)", ["nginx: TLS"]),
    "sapi": (516, 85, 150, 90, "Supplier API (2)", ["Node: supplier routes only", "live signals", "own database user"]),
    "tapi": (516, 320, 150, 90, "Staff API (2)", ["the same image,", "staff routes only", "live signals"]),
    "worker": (516, 490, 150, 90, "Worker (2)", ["deadlines, reminders,", "escalation, file jobs", "by nearest deadline"]),
    "integ": (516, 675, 150, 90, "Integration service", ["only holder of PLM and", "ERP passwords; outbox;", "logs every call"]),
    "mongo": (806, 80, 150, 80, "MongoDB (3 nodes)", ["records, jobs, outbox,", "append-only audit"]),
    "files": (806, 195, 150, 80, "Object store", ["quarantine, workbooks,", "scans, 3D models"]),
    "scan": (806, 368, 150, 48, "Malware scanner", ["ClamAV"]),
    "docs": (806, 436, 150, 48, "Document service", ["Python: read and check"]),
    "gpu": (806, 508, 150, 52, "Model server (2 GPUs)", ["vLLM, open-weight model"]),
    "cad": (806, 580, 150, 48, "Model converter", ["CAD export to glTF"]),
    "backup": (1054, 130, 150, 90, "Backup storage", ["second site,", "cannot be overwritten;", "daily audit seal"]),
    "mon": (1054, 370, 150, 70, "Monitoring", ["metrics, logs, alerts"]),
    "plm": (1054, 560, 150, 56, "PLM", ["parts, CAD exports"]),
    "erp": (1054, 636, 150, 56, "ERP", ["awards, supplier codes"]),
    "mail": (1054, 712, 150, 56, "Mail server", ["invitations, reminders"]),
}
# from, to, points, label (one string per line), label centre, dashed
EDGES = [
    ("sup", "edge", [(170, 130), (268, 130)], ["HTTPS", "WSS"], (219, 130), False),
    ("edge", "sapi", [(418, 130), (516, 130)], ["HTTPS", "WSS"], (467, 130), False),
    ("staff", "inproxy", [(170, 365), (268, 365)], ["HTTPS", "WSS"], (219, 365), False),
    ("inproxy", "tapi", [(418, 365), (516, 365)], ["HTTPS", "WSS"], (467, 365), False),
    ("staff", "idp", [(95, 400), (95, 510)], ["OIDC", "over HTTPS"], (95, 455), False),
    ("tapi", "idp", [(516, 395), (486, 395), (486, 545), (170, 545)], ["OIDC token exchange, HTTPS"], (330, 545), False),
    ("sapi", "mongo", [(666, 110), (806, 110)], ["MongoDB, TLS"], (754, 110), False),
    ("sapi", "files", [(666, 150), (688, 150), (688, 215), (806, 215)], [], None, False),
    ("tapi", "mongo", [(666, 340), (702, 340), (702, 130), (806, 130)], [], None, False),
    ("tapi", "files", [(666, 360), (716, 360), (716, 235), (806, 235)], ["S3, HTTPS"], (762, 235), False),
    ("worker", "mongo", [(666, 505), (730, 505), (730, 148), (806, 148)], [], None, False),
    ("worker", "files", [(666, 520), (744, 520), (744, 255), (806, 255)], [], None, False),
    ("worker", "scan", [(666, 535), (758, 535), (758, 392), (806, 392)], ["clamd"], (783, 381), False),
    ("worker", "docs", [(666, 550), (772, 550), (772, 460), (806, 460)], ["HTTPS"], (778, 478), False),
    ("worker", "cad", [(666, 565), (700, 565), (700, 604), (806, 604)], ["HTTPS"], (752, 604), False),
    ("docs", "gpu", [(881, 484), (881, 508)], ["HTTPS"], (916, 496), False),
    ("worker", "integ", [(591, 580), (591, 675)], ["HTTPS"], (591, 628), False),
    ("mongo", "backup", [(956, 120), (1010, 120), (1010, 160), (1054, 160)], ["HTTPS"], (1010, 140), False),
    ("files", "backup", [(956, 235), (1010, 235), (1010, 195), (1054, 195)], ["S3, HTTPS"], (1008, 235), False),
    ("mon", "docs", [(1054, 405), (1005, 405), (1005, 460), (956, 460)], ["metrics", "from every", "service,", "HTTPS"], (1005, 500), True),
    ("integ", "plm", [(666, 690), (1000, 690), (1000, 588), (1054, 588)], ["HTTPS, read only"], (840, 690), False),
    ("integ", "erp", [(666, 718), (1018, 718), (1018, 664), (1054, 664)], ["HTTPS, only for an approved award"], (840, 718), False),
    ("integ", "mail", [(666, 746), (1054, 746)], ["SMTP, STARTTLS"], (840, 746), False),
]
FONT = "Segoe UI, Arial, sans-serif"


def svg() -> str:
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" font-family="{FONT}">',
           '<defs><marker id="a" viewBox="0 0 8 8" refX="7.5" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0.6L8 4L0 7.4z" fill="#33485e"/></marker></defs>',
           f'<rect width="{W}" height="{H}" fill="#fff"/>',
           '<text x="10" y="22" font-size="13" fill="#5a6675">Coloured boxes are separate networks with a firewall between them. From the internet, only port 443 of the edge proxy can be reached. Lines into the same box use the same protocol. (2) means two instances.</text>']
    for x, y, w, h, title, colour in ZONES.values():
        out.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="8" fill="{colour}" stroke="#8a99a8" stroke-dasharray="6 4"/><text x="{x + 10}" y="{y + 20}" font-size="12" font-weight="600" fill="#3d4957">{escape(title)}</text>')
    for _, _, points, _, _, dashed in EDGES:
        out.append(f'<polyline points="{" ".join(f"{x},{y}" for x, y in points)}" fill="none" stroke="#33485e" stroke-width="1.3" marker-end="url(#a)"{" stroke-dasharray=\"5 4\"" if dashed else ""}/>')
    for x, y, w, h, title, notes in NODES.values():
        top = y + h / 2 - (15 + 13 * len(notes)) / 2 + 12
        out.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="#fff" stroke="#0b4f8a" stroke-width="1.4"/><text x="{x + w / 2}" y="{top}" text-anchor="middle" font-size="13" font-weight="600" fill="#12202e">{escape(title)}</text>')
        out += [f'<text x="{x + w / 2}" y="{top + 14 + 13 * i}" text-anchor="middle" font-size="11" fill="#4a5867">{escape(n)}</text>' for i, n in enumerate(notes)]
    for _, _, _, label, at, _ in EDGES:
        if label:
            width = max(len(t) for t in label) * 5.7 + 6
            out.append(f'<rect x="{at[0] - width / 2}" y="{at[1] - 6.5 * len(label) - 1}" width="{width}" height="{13 * len(label) + 2}" fill="#fff" fill-opacity=".94" rx="2"/>')
            out += [f'<text x="{at[0]}" y="{at[1] - 6.5 * len(label) + 10 + 13 * i}" text-anchor="middle" font-size="11" fill="#7a3b00">{escape(t)}</text>' for i, t in enumerate(label)]
    return "\n".join(out + ["</svg>"])


def drawio() -> str:
    cells = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>']

    def box(key, x, y, w, h, value, style):
        cells.append(f'<mxCell id="{key}" value={quoteattr(value)} style="{style}" vertex="1" parent="1"><mxGeometry x="{x}" y="{y}" width="{w}" height="{h}" as="geometry"/></mxCell>')

    for key, (x, y, w, h, title, colour) in ZONES.items():
        box(key, x, y, w, h, title, f"rounded=1;arcSize=4;html=1;dashed=1;fillColor={colour};strokeColor=#8a99a8;verticalAlign=top;align=left;spacingLeft=8;fontStyle=1;fontSize=12;")
    for key, (x, y, w, h, title, notes) in NODES.items():
        box(key, x, y, w, h, f"<b>{escape(title)}</b><br><font style='font-size:11px'>{'<br>'.join(map(escape, notes))}</font>", "rounded=1;arcSize=8;html=1;whiteSpace=wrap;fillColor=#ffffff;strokeColor=#0b4f8a;fontSize=13;")
    for i, (a, b, points, label, at, dashed) in enumerate(EDGES):
        def port(key, p):
            x, y, w, h, *_ = NODES[key]
            return (p[0] - x) / w, (p[1] - y) / h
        (ex, ey), (nx, ny) = port(a, points[0]), port(b, points[-1])
        middle = "".join(f'<mxPoint x="{x}" y="{y}"/>' for x, y in points[1:-1])
        style = f"edgeStyle=orthogonalEdgeStyle;html=1;endArrow=block;endSize=5;strokeColor=#33485e;fontColor=#7a3b00;fontSize=11;labelBackgroundColor=#ffffff;exitX={ex:.3f};exitY={ey:.3f};exitDx=0;exitDy=0;entryX={nx:.3f};entryY={ny:.3f};entryDx=0;entryDy=0;" + ("dashed=1;" if dashed else "")
        cells.append(f'<mxCell id="e{i}" value={quoteattr("<br>".join(map(escape, label)))} style="{style}" edge="1" parent="1" source="{a}" target="{b}"><mxGeometry relative="1" as="geometry"><Array as="points">{middle}</Array></mxGeometry></mxCell>')
    return f'<mxfile><diagram name="Architecture"><mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" page="1" pageWidth="{W}" pageHeight="{H}"><root>{"".join(cells)}</root></mxGraphModel></diagram></mxfile>'


here = Path(__file__).parent
(here / "architecture.svg").write_text(svg(), encoding="utf-8")
(here / "architecture.drawio").write_text(drawio(), encoding="utf-8")
