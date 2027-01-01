#!/usr/bin/env python3
"""Immich Wrapped : serveur local (bibliothèque standard uniquement).

Il sert l'éditeur et relaie les lectures vers Immich ; la clé API ne quitte pas ce processus.
"""
import json
import os
import re
import shutil
import sys
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

IMMICH = os.environ.get("IMMICH_URL", "").rstrip("/").removesuffix("/api")
KEY = os.environ.get("IMMICH_API_KEY", "")
STATIC = Path(__file__).parent / "static"
UUID = r"[0-9a-fA-F-]{36}"
MEDIA = [
    (rf"/media/thumb/({UUID})", "/assets/{}/thumbnail?size=thumbnail"),
    (rf"/media/preview/({UUID})", "/assets/{}/thumbnail?size=preview"),
    (rf"/media/video/({UUID})", "/assets/{}/video/playback"),
    (rf"/media/person/({UUID})", "/people/{}/thumbnail"),
]


def immich(path, body=None, headers=None):
    req = urllib.request.Request(
        f"{IMMICH}/api{path}",
        data=None if body is None else json.dumps(body).encode(),
        headers={"x-api-key": KEY, "Content-Type": "application/json", **(headers or {})},
    )
    return urllib.request.urlopen(req, timeout=60)


def seconds(duration):
    """Immich renvoie des millisecondes (récent) ou "H:MM:SS.ffffff" (ancien)."""
    if isinstance(duration, str):
        h, m, s = duration.split(":")
        return int(h) * 3600 + int(m) * 60 + float(s)
    return (duration or 0) / 1000


def wrapped(year):
    with immich("/users/me") as r:
        me = json.load(r)
    assets, people, page = [], {}, 1
    while page:
        # Marge d'un jour : le filtre porte sur l'UTC, l'année se juge en heure locale.
        with immich("/search/metadata", {
            "takenAfter": f"{year - 1}-12-31T00:00:00.000Z",
            "takenBefore": f"{year + 1}-01-02T00:00:00.000Z",
            "visibility": "timeline", "withExif": True, "withPeople": True,
            "page": int(page), "size": 1000,
        }) as r:
            res = json.load(r)["assets"]
        for a in res["items"]:
            if not a["localDateTime"].startswith(str(year)):
                continue
            exif = a.get("exifInfo") or {}
            named = [p for p in a.get("people") or [] if p.get("name") and not p.get("isHidden")]
            # La recherche inclut les partenaires affichés dans la chronologie (case côté client).
            partner = a["ownerId"] != me["id"]
            for p in named:
                if p["id"] not in people or not partner:
                    people[p["id"]] = (p["name"], partner)
            assets.append({
                "id": a["id"],
                "p": partner,
                "t": a["localDateTime"][:19],
                "v": a["type"] == "VIDEO",
                "fav": a["isFavorite"],
                "dur": seconds(a.get("duration")) if a["type"] == "VIDEO" else 0,
                "city": exif.get("city") or "",
                "country": exif.get("country") or "",
                "camera": (exif.get("model") or "").strip(),
                "people": [p["id"] for p in named],
            })
        page = res.get("nextPage")
    # Deux comptes peuvent avoir chacun leur fiche pour la même personne : regroupées par nom,
    # en gardant de préférence la sienne.
    ids = {}
    for pid, (name, partner) in sorted(people.items(), key=lambda item: item[1][1]):
        ids.setdefault(name.strip().casefold(), pid)
    for a in assets:
        a["people"] = list(dict.fromkeys(ids[people[pid][0].strip().casefold()] for pid in a["people"]))
    assets.sort(key=lambda a: a["t"])
    return {"year": year, "user": me.get("name", ""), "assets": assets,
            "people": {pid: people[pid][0] for pid in ids.values()}}


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript",
                      ".apk": "application/vnd.android.package-archive"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC), **kwargs)

    def end_headers(self):
        # Après une mise à jour, le navigateur doit reprendre les nouveaux fichiers.
        if not self.path.startswith("/media/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlsplit(self.path)
        try:
            if url.path == "/api/wrapped":
                year = parse_qs(url.query).get("year", [""])[0]
                if not re.fullmatch(r"\d{4}", year):
                    return self.send_json(400, {"error": "Année invalide"})
                return self.send_json(200, wrapped(int(year)))
            for pattern, target in MEDIA:
                if m := re.fullmatch(pattern, url.path):
                    return self.relay(target.format(m[1]))
            return super().do_GET()
        except urllib.error.HTTPError as e:
            self.send_json(502, {"error": f"Immich a répondu {e.code} : {e.read(300).decode(errors='replace')}"})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except OSError as e:
            self.send_json(502, {"error": f"Immich injoignable : {e}"})

    def relay(self, path):
        ranged = self.headers.get("Range")
        with immich(path, headers={"Range": ranged} if ranged else None) as r:
            self.send_response(r.status)
            for h in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"):
                if r.headers.get(h):
                    self.send_header(h, r.headers[h])
            self.send_header("Cache-Control", "private, max-age=86400")
            self.end_headers()
            try:
                shutil.copyfileobj(r, self.wfile)
            except OSError:
                # En-têtes déjà partis : on coupe, sans écrire d'erreur au milieu du média.
                self.close_connection = True


if __name__ == "__main__":
    if not IMMICH or not KEY:
        sys.exit("Définir IMMICH_URL et IMMICH_API_KEY.")
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8080"))
    print(f"Immich Wrapped : http://{host}:{port}")
    ThreadingHTTPServer((host, port), Handler).serve_forever()
