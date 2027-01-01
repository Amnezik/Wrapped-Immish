# Immich Wrapped

Fait une vidéo retraçant une année à partir de votre Immich, la laisse retoucher librement et l'exporte. Pensé pour le téléphone et le PC.

## Lancer

Créez une clé API dans Immich avec les droits `user.read`, `asset.read`, `asset.view` et `person.read`.

```sh
IMMICH_URL=http://immich.lan:2283 IMMICH_API_KEY=xxx python3 wrapped.py
```

Ouvrez http://127.0.0.1:8080. Python 3.9 ou plus, aucune dépendance.

### Synology / Xpenology (Container Manager)

1. Container Manager > Projet > Créer, collez [`compose.yaml`](compose.yaml) et remplacez les valeurs.
2. Ouvrez `http://IP_DU_NAS:8080`.

Accès par un nom de domaine en HTTP simple : ajoutez-le dans `ALLOWED_HOSTS` (ex. `ALLOWED_HOSTS: "wrapped.exemple.fr"`). Adresse IP, noms locaux et proxy HTTPS passent sans réglage.

L'application n'a **pas d'authentification** : quiconque l'atteint voit vos photos. Ne l'exposez pas sans un proxy qui authentifie.

## Créer

1. **Filtres** : année, puis (facultatif) personnes, lieux, appareils photo. Toucher pour inclure, appui long pour exclure. La case « partenaires » ajoute leurs photos affichées dans votre chronologie.
2. **Choix mois par mois** : une proposition est précochée. Toucher pour cocher, appui long pour voir en grand. « Créer la vidéo » à tout moment : les mois non ouverts gardent la proposition.
3. **Montage** : chaque média choisi apparaît une fois, dans l'ordre, avec le mois et la ville, entre une couverture et une carte de fin. Année, filtres et musique sont retrouvés à la visite suivante.

## Retoucher

- **Frise** : tirer la poignée de la diapo sélectionnée change sa durée ; en dessous, déplacer, dupliquer, supprimer (ou appui long : la diapo rougit puis disparaît), sélectionner plusieurs diapos.
- **Médias** : toucher la vignette, ou deux fois la diapo ou l'aperçu, remplace la photo ou la vidéo ; « Mosaïque… » en réunit plusieurs, et un curseur fixe le début de l'extrait d'une vidéo. Sur l'aperçu : glisser pour recadrer, pincer pour zoomer.
- **Diapo** : durée, verrou, transition, fond. **Film** : musique et rythme, durée totale, format, sauvegarde en fichier.
- « ‹ Photos » revient au choix des médias en conservant le montage. Les montages de l'année sont listés à l'accueil.
- **Sur PC** : Espace lecture, F plein écran, flèches, Ctrl+Z, Ctrl+D, Suppr, Maj+clic pour une série, musique à déposer sur la page.

## Export vidéo

- Enregistré par le navigateur, en temps réel : 1 min de vidéo prend au moins 1 min. Écran allumé, page au premier plan.
- MP4 si le navigateur le permet, sinon WebM. 720p par défaut sur téléphone.
- Extraits vidéo muets par défaut ; « Médias > Garder le son de la vidéo » se règle vidéo par vidéo (ou pour toute une sélection) et baisse la musique pendant ce temps.
- Musique choisie avant de créer le montage : son tempo est détecté et les changements de diapo tombent sur ses battements (points jaunes de la frise), même après une retouche. Réglage dans « Film > Caler sur le rythme ». La musique reste dans le navigateur, pas dans le fichier sauvegardé.

## Mettre à jour

« Mise à jour disponible » apparaît en haut de l'accueil : touchez, puis « Mettre à jour ». Autre moyen : redémarrer le conteneur `immich-wrapped` et recharger la page. Si GitHub est injoignable, la version précédente reste en service.

Le [`compose.yaml`](compose.yaml) actuel essaie chaque nouvelle version avant de l'adopter et garde l'ancienne si elle ne démarre pas. Pour rester sur une version précise, mettez son identifiant de commit dans `REF`.

## Crédits

Charte graphique et police [Google Sans](https://fonts.google.com/specimen/Google+Sans) (SIL OFL) reprises d'[Immich](https://github.com/immich-app/immich), icônes [Material Design](https://github.com/Templarian/MaterialDesign) (Apache 2.0). Projet non affilié à Immich.
