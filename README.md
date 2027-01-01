# Immich Wrapped

Génère la rétrospective d'une année à partir de votre Immich, la laisse éditer librement et l'exporte en vidéo.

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

## Éditer

- Montage automatique, puis tout est modifiable : textes, chiffres, classements, médias, couleurs, transitions, ordre.
- Durée totale (15/30/60/90 s ou libre), répartie sur les diapos non verrouillées ; durée par diapo en étirant son bord.
- Multi-sélection, duplication, annulation, recadrage et zoom à la souris.
- Sauvegarde automatique dans le navigateur ; export et import du projet en JSON.

## Export vidéo

- Enregistré par le navigateur, en temps réel : 60 s de vidéo prennent 60 s. L'onglet doit rester visible.
- MP4 si le navigateur le permet, sinon WebM.
- Les extraits vidéo sont muets. La musique choisie n'est pas enregistrée dans le projet.

## Crédits

Charte graphique et police [Google Sans](https://fonts.google.com/specimen/Google+Sans) (SIL OFL) reprises d'[Immich](https://github.com/immich-app/immich). Projet non affilié à Immich.
