"""Envoie les cartes Press'ing directement dans Anki (sur l'ordinateur d'Alicia).

Usage : python3 scripts/anki_envoyer.py [AAAA-MM-JJ]
Il faut qu'Anki soit ouvert, avec l'add-on AnkiConnect (code 2055492159).
N'ajoute que les cartes qui n'existent pas déjà dans les paquets de la matière
(ESH, ANGLAIS, ESPAGNOL), puis lance la synchronisation AnkiWeb.
"""
import html
import json
import re
import sys
import unicodedata
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import anki as anki_mod

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
CONFIG = json.loads((ROOT / "scripts" / "anki_config.json").read_text(encoding="utf-8"))
MODEL_NAME = CONFIG["modele"]["name"]
SUBJECT_DECKS = {"esh": "deck:ESH", "anglais": "deck:ANGLAIS", "espagnol": "deck:ESPAGNOL"}


def anki(action, **params):
    req = urllib.request.Request("http://127.0.0.1:8765",
                                 json.dumps({"action": action, "version": 6, "params": params}).encode("utf-8"),
                                 {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        rep = json.loads(r.read().decode("utf-8"))
    if rep.get("error"):
        raise RuntimeError(rep["error"])
    return rep.get("result")


def norm(text):
    s = html.unescape(re.sub(r"<[^>]+>", " ", text or ""))
    s = unicodedata.normalize("NFKC", s).lower().strip()
    s = re.sub(r"[\s\u00a0]+", " ", s)
    s = re.sub(r"^[.,;:!?\s\"«»]+|[.,;:!?\s\"«»]+$", "", s)
    s = re.sub(r"^(?:le |la |les |l'|un |une |des |el |los |las |una |the |a |an |to )", "", s)
    return s


def existing_keys(matiere):
    nids = anki("findNotes", query=SUBJECT_DECKS[matiere])
    keys = set()
    for i in range(0, len(nids), 500):
        for n in anki("notesInfo", notes=nids[i:i + 500]):
            flds = n.get("fields", {})
            q = norm(flds.get("Question", {}).get("value", ""))
            r = norm(flds.get("Réponse", {}).get("value", ""))
            if matiere == "esh":
                if q:
                    keys.add(("q", q))
            else:
                if r:
                    keys.add(("r", r))
                if q:
                    keys.add(("q", q))
    return keys


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    date = args[0] if args else sorted(json.loads((DATA / "index.json").read_text(encoding="utf-8"))["editions"], reverse=True)[0]
    ed_path = DATA / "editions" / f"{date}.json"
    if not ed_path.exists():
        sys.exit(f"Édition introuvable : {ed_path}")
    try:
        anki("version")
    except Exception:
        print("Anki est fermé (ou AnkiConnect n'est pas installé) : cartes non envoyées. "
              "Alicia pourra les importer avec le bouton Anki du site.")
        return

    ed = json.loads(ed_path.read_text(encoding="utf-8"))
    seen = {m: existing_keys(m) for m in SUBJECT_DECKS}
    to_add = []
    skipped = 0

    for c in ed.get("cards", []):
        m = c.get("matiere")
        if m not in SUBJECT_DECKS:
            continue
        for deck, fields, tags in anki_mod.notes_of(c):
            nq = norm(fields.get("Question", ""))
            nr = norm(fields.get("Réponse", ""))
            is_dup = (("q", nq) in seen[m]) if m == "esh" else ((("r", nr) in seen[m]) or (("q", nq) in seen[m]))
            if is_dup:
                skipped += 1
                continue
            if m == "esh" and nq:
                seen[m].add(("q", nq))
            elif m != "esh":
                if nr:
                    seen[m].add(("r", nr))
                if nq:
                    seen[m].add(("q", nq))
            note_fields = {f["name"]: fields.get(f["name"], "") for f in CONFIG["modele"]["flds"]}
            to_add.append({
                "deckName": deck,
                "modelName": MODEL_NAME,
                "fields": note_fields,
                "options": {"allowDuplicate": True},
                "tags": tags,
            })

    ok = 0
    if to_add:
        for deck in sorted({n["deckName"] for n in to_add}):
            anki("createDeck", deck=deck)
        res = anki("addNotes", notes=to_add)
        ok = sum(1 for x in res if x is not None)

    try:
        anki("sync")
        sync = "synchronisé avec AnkiWeb"
    except Exception as e:
        sync = f"synchronisation AnkiWeb impossible ({e})"
    print(f"Anki : {ok} nouvelle(s) carte(s) ajoutée(s), {skipped} doublon(s) ignoré(s) pour le {date}, {sync}.")


if __name__ == "__main__":
    main()
