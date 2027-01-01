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

1. Choisissez l'année, puis (facultatif) des personnes, des lieux, des appareils photo : l'un **ou** l'autre dans une catégorie, les deux à la fois entre catégories. Appui long (ou clic droit) : exclure une personne, un lieu ou un appareil.

La case « Inclure les photos des partenaires » (décochée par défaut) ajoute celles des partenaires affichés dans votre chronologie Immich. Les personnes de même nom sont regroupées.
2. Choisissez format, durée et musique, puis « Créer ma vidéo ».

Le montage écarte les rafales, répartit les plans sur les mois, privilégie les favoris et affiche le mois et la ville.

## Retoucher

Appui long sur une diapo de la frise : la supprimer. Médias, textes, cartes titre, ordre, durées (préréglage ou libre), transitions, cadrage (glisser, pincer), sélection multiple, annulation. Un montage est sauvegardé dans le navigateur par année et jeu de filtres ; export et import en JSON.

## Export vidéo

- Enregistré par le navigateur, en temps réel : 1 min de vidéo prend au moins 1 min. Écran allumé, page au premier plan.
- MP4 si le navigateur le permet, sinon WebM. 720p par défaut sur téléphone.
- Les extraits vidéo sont muets. La musique choisie n'est pas enregistrée dans le projet.

## Mettre à jour

Redémarrez le conteneur `immich-wrapped`, puis rechargez la page.

## Crédits

Charte graphique et police [Google Sans](https://fonts.google.com/specimen/Google+Sans) (SIL OFL) reprises d'[Immich](https://github.com/immich-app/immich). Projet non affilié à Immich.
