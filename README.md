# Immich Wrapped

Fait une vidéo retraçant une année à partir de votre Immich, la laisse retoucher librement et l'exporte. Pensé pour le téléphone.

## Lancer

Créez une clé API dans Immich avec les droits `user.read`, `asset.read`, `asset.view` et `person.read`.

```sh
IMMICH_URL=http://immich.lan:2283 IMMICH_API_KEY=xxx python3 wrapped.py
```

Ouvrez http://127.0.0.1:8080. Python 3.9 ou plus, aucune dépendance.

### Synology / Xpenology (Container Manager)

1. Container Manager > Projet > Créer, collez [`compose.yaml`](compose.yaml) et remplacez les valeurs.
2. Ouvrez `http://IP_DU_NAS:8080`.

**Mise à jour** : redémarrez le conteneur. Si GitHub est injoignable, la version précédente reste en service.

L'application n'a **pas d'authentification** : quiconque l'atteint voit vos photos. Ne l'exposez pas sans un proxy qui authentifie.

## Créer

1. **Filtres** : année, puis (facultatif) personnes, lieux, appareils photo. Toucher pour inclure, appui long pour exclure. La case « partenaires » ajoute leurs photos affichées dans votre chronologie.
2. **Choix mois par mois** : une proposition est précochée. Toucher pour cocher, appui long pour voir en grand. « Créer la vidéo » à tout moment : les mois non ouverts gardent la proposition.
3. **Montage** : chaque média choisi apparaît une fois, dans l'ordre, avec le mois et la ville, entre une couverture et une carte de fin. Année, filtres et musique sont retrouvés à la visite suivante.

## Retoucher

« Plus > Modifier ma sélection » revient au choix des médias en conservant textes et cadrages. Dans la frise, tirer la poignée de la diapo sélectionnée change sa durée ; un appui long la supprime. Aussi : cartes titre, ordre, durées, transitions, cadrage (glisser, pincer), annulation, export et import JSON.

## Export vidéo

- Enregistré par le navigateur, en temps réel : 1 min de vidéo prend au moins 1 min. Écran allumé, page au premier plan.
- MP4 si le navigateur le permet, sinon WebM. 720p par défaut sur téléphone.
- Extraits vidéo muets par défaut ; « Plus > Son des vidéos » garde leur son et baisse la musique pendant ce temps.
- Musique choisie avant de créer le montage : son tempo est détecté et les changements de diapo tombent sur ses battements (points jaunes de la frise), même après une retouche. Densité ou désactivation dans « Durée > Aimanter au rythme ». La musique reste dans le navigateur, pas dans le projet sauvegardé.

## Mettre à jour

Redémarrez le conteneur `immich-wrapped`, puis rechargez la page.

## Crédits

Charte graphique et police [Google Sans](https://fonts.google.com/specimen/Google+Sans) (SIL OFL) reprises d'[Immich](https://github.com/immich-app/immich). Projet non affilié à Immich.
