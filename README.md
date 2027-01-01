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
3. **Montage** : chaque média choisi apparaît une fois, dans l'ordre, avec le mois et la ville.

## Retoucher

« Plus > Modifier ma sélection » revient au choix des médias en conservant textes et cadrages. Appui long sur une diapo de la frise : la supprimer. Aussi : cartes titre, ordre, durées, transitions, cadrage (glisser, pincer), annulation, export et import JSON.

## Application Android (Android 10 ou plus)

Elle affiche votre serveur : le conteneur Docker reste nécessaire. Depuis le téléphone, ouvrez `http://IP_DU_NAS:PORT/immich-wrapped.apk`, installez, puis saisissez `IP_DU_NAS:PORT`. En plus du navigateur : vidéo enregistrée dans la galerie, partage, écran maintenu allumé pendant l'export, bouton retour.

L'interface se met à jour avec le conteneur ; l'APK n'est à réinstaller que si son code (`android/`) change. Pour la reconstruire, voir `android/build.sh` (même clé de signature exigée).

## Export vidéo

- Enregistré par le navigateur, en temps réel : 1 min de vidéo prend au moins 1 min. Écran allumé, page au premier plan.
- MP4 si le navigateur le permet, sinon WebM. 720p par défaut sur téléphone.
- Les extraits vidéo sont muets. La musique choisie n'est pas enregistrée dans le projet.

## Mettre à jour

Redémarrez le conteneur `immich-wrapped`, puis rechargez la page.

## Crédits

Charte graphique et police [Google Sans](https://fonts.google.com/specimen/Google+Sans) (SIL OFL) reprises d'[Immich](https://github.com/immich-app/immich). Projet non affilié à Immich.
