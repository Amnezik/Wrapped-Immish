#!/usr/bin/env python3
"""Immich Wrapped : serveur local (bibliothèque standard uniquement).

Il sert l'éditeur et relaie les lectures vers Immich ; la clé API ne quitte pas ce processus.
"""
import http.client
import io
import json
import os
import re
import shutil
import signal
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.request
import zlib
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

# Mise à jour : le conteneur retélécharge cette branche à chaque démarrage.
REPO = "Amnezik/Wrapped-Immish"
VERSION = (Path(__file__).parent / "VERSION").read_text().strip()  # rempli par GitHub dans l'archive
SHA, DATE = VERSION.split() if re.fullmatch(r"[0-9a-f]{40} [\d-]{10}", VERSION) else ("", "")
UPDATABLE = bool(SHA) and os.path.exists("/tmp/src.tgz") and os.environ.get("REF", "main") == "main"
BOOT = str(time.time())
news = {"at": 0, "notes": []}
exporting = 0  # dernier signe de vie d'un appareil en train d'exporter


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Suivre une redirection enverrait la clé API à une autre adresse."""
    def redirect_request(self, *args):
        return None


opener = urllib.request.build_opener(NoRedirect)


def immich(path, body=None, headers=None):
    req = urllib.request.Request(
        f"{IMMICH}/api{path}",
        data=None if body is None else json.dumps(body).encode(),
        headers={"x-api-key": KEY, "Content-Type": "application/json", **(headers or {})},
    )
    return opener.open(req, timeout=60)


def seconds(duration):
    """Immich renvoie des millisecondes (récent) ou "H:MM:SS.ffffff" (ancien)."""
    if isinstance(duration, str):
        try:
            h, m, s = duration.split(":")
            return int(h) * 3600 + int(m) * 60 + float(s)
        except ValueError:
            return 0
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
            if not (a.get("localDateTime") or "").startswith(str(year)):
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
                "fav": bool(a.get("isFavorite")),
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


def check_news():
    """Nouveautés publiées depuis la version installée : titres des commits."""
    try:
        with urllib.request.urlopen(f"https://api.github.com/repos/{REPO}/compare/{SHA}...main", timeout=5) as r:
            commits = json.load(r)["commits"]
        news.update(at=time.time(), notes=[c["commit"]["message"].split("\n")[0] for c in reversed(commits)][:20])
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
        news["at"] = time.time() - 5 * 3600  # nouvel essai dans une heure


def check_archive():
    """Lit l'archive en entier avant d'arrêter quoi que ce soit ; renvoie un refus, ou None."""
    with urllib.request.urlopen(f"https://github.com/{REPO}/archive/refs/heads/main.tar.gz", timeout=20) as r:
        raw = r.read()
    with tarfile.open(fileobj=io.BytesIO(raw)) as tar:
        files = {m.name.split("/", 1)[-1]: tar.extractfile(m).read() for m in tar if m.isfile()}
    compile(files["wrapped.py"], "wrapped.py", "exec")
    if not files["static/index.html"] or not files["static/app.js"]:
        return "Archive incomplète."
    return "Vous avez déjà la dernière version." if files["VERSION"].decode().startswith(SHA) else None


def known_host(headers):
    """Un site malveillant peut faire pointer son nom vers cette machine (DNS rebinding) : seuls les
    noms locaux sont admis. En HTTPS l'attaque échoue, et le navigateur envoie alors Sec-Fetch-Site."""
    host = re.sub(r":\d+$", "", headers.get("Host", "")).strip("[]").rstrip(".").lower()
    return ("." not in host or re.fullmatch(r"[\d.]+", host) or host.endswith((".local", ".lan", ".home", ".home.arpa", ".internal"))
            or host in os.environ.get("ALLOWED_HOSTS", "").lower().replace(",", " ").split() or "Sec-Fetch-Site" in headers)


def explain(e):
    """Erreur d'Immich traduite en action."""
    if e.code == 401:
        return "Clé API refusée par Immich : vérifiez IMMICH_API_KEY."
    if e.code == 403:
        return f"Droit manquant sur la clé API : {e.read(300).decode(errors='replace')}"
    if 300 <= e.code < 400:
        return f"Immich redirige vers {e.headers.get('Location', '?')} : mettez cette adresse dans IMMICH_URL."
    return f"Immich a répondu {e.code} : {e.read(300).decode(errors='replace')}"


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC), **kwargs)

    def end_headers(self):
        # Après une mise à jour, le navigateur doit reprendre les nouveaux fichiers.
        if not getattr(self, "path", "").startswith("/media/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def refused(self):
        if known_host(self.headers):
            return False
        self.send_json(403, {"error": "Nom de domaine non reconnu : ajoutez-le à la variable ALLOWED_HOSTS du conteneur "
                                      "(exemple ALLOWED_HOSTS: wrapped.exemple.fr), ou utilisez l'adresse IP."})
        return True

    def do_POST(self):
        # L'en-tête propre à l'application bloque les requêtes lancées par un autre site.
        if self.refused():
            return None
        if not self.headers.get("X-Wrapped"):
            return self.send_json(403, {"error": "Refusé"})
        if self.path != "/api/update" or not UPDATABLE:
            return self.send_json(404, {"error": "Mise à jour indisponible ici."})
        if time.time() - exporting < 45:
            return self.send_json(409, {"error": "Un export est en cours sur un appareil : réessayez ensuite."})
        try:
            problem = check_archive()
        except (OSError, EOFError, KeyError, SyntaxError, ValueError, tarfile.TarError, zlib.error, http.client.HTTPException) as e:
            problem = f"Nouvelle version illisible, rien n'a changé ({e})."
        if problem or time.time() - exporting < 45:
            return self.send_json(409, {"error": problem or "Un export vient de commencer sur un appareil : réessayez ensuite."})
        self.send_json(200, {})
        threading.Timer(0.5, os._exit, [0]).start()  # Docker relance le conteneur, qui retélécharge le code

    def version(self, busy):
        global exporting
        if busy:
            exporting = time.time()
        elif UPDATABLE and time.time() - news["at"] > 6 * 3600:
            check_news()
        self.send_json(200, {"sha": SHA[:7], "date": DATE, "boot": BOOT, "notes": news["notes"]})

    def do_GET(self):
        if self.refused():
            return None
        url = urlsplit(self.path)
        try:
            if url.path == "/api/version":
                return self.version(url.query == "busy")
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
            self.send_json(e.code if url.path.startswith("/media/") and e.code in (404, 416) else 502, {"error": explain(e)})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except TimeoutError:
            self.send_json(502, {"error": "Immich met trop de temps à répondre : réessayez."})
        except OSError as e:
            self.send_json(502, {"error": f"Immich injoignable : {getattr(e, 'reason', e)}"})
        except (ValueError, KeyError, TypeError, AttributeError, http.client.HTTPException) as e:
            self.send_json(502, {"error": f"Réponse inattendue : IMMICH_URL mène-t-il bien à Immich ? ({type(e).__name__} {e})"})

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
    signal.signal(signal.SIGTERM, lambda *_: sys.exit())
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8080"))
    print(f"Immich Wrapped : http://{host}:{port}")
    ThreadingHTTPServer((host, port), Handler).serve_forever()
