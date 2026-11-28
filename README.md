# GTAK

Outil maison de coordination tactique d'équipe : carte partagée en temps réel, positions des coéquipiers, désignation d'objectif, zones, postes de bouclage, chat, alerte, et dossier d'intervention avec photos et plans.

**100 % fait maison** : notre serveur, notre protocole, notre application. Aucune dépendance à TAK / ATAK / iTAK.

> ⚠️ Projet personnel en développement. Utilisez **uniquement des données fictives** (exercices) tant que l'outil n'a pas été validé et homologué. Voir `docs/01-analyse-et-conception.md`, section 6.

## Démarrage rapide (en interne, sur un PC ou un Mac)

Prérequis : [Node.js](https://nodejs.org) 22.5 ou plus récent, et `openssl` (présent par défaut sur Mac et Linux).

```bash
npm install
npm run certs      # crée le certificat HTTPS (indispensable pour la localisation sur iPhone)
npm start
```

Au démarrage, le serveur affiche ses adresses et les deux codes :

```
=== Serveur GTAK démarré ===
  Local  : https://localhost:8443
  Réseau : https://192.168.1.20:8443
  Code équipe : 482913
  Code chef   : 105377
```

Les codes sont générés au premier lancement et conservés dans `data/config.json`. On peut aussi les imposer avec `GTAK_TEAM_CODE=… GTAK_CHEF_CODE=… npm start`.

## Connecter les iPhone (même réseau Wi-Fi que le PC)

1. Dans Safari, ouvrir `https://<adresse réseau>:8443/ca.crt`, puis accepter le téléchargement du profil.
2. **Réglages → Profil téléchargé → Installer.**
3. **Réglages → Général → Informations → Réglages des certificats** : activer **GTAK CA locale**.
4. Ouvrir `https://<adresse réseau>:8443` dans Safari et se connecter avec un indicatif (ex. `ALPHA 1`) et le code équipe. Les chefs utilisent le code chef.
5. Bouton Partager → **Sur l'écran d'accueil** : GTAK s'ouvre alors en plein écran, comme une application.
6. Autoriser la localisation quand Safari la demande.

Si l'adresse IP du PC change, relancer `npm run certs` (en ajoutant au besoin l'adresse : `npm run certs -- 192.168.1.20`). L'autorité installée sur les iPhone reste valable.

## Fond de carte

Le fond par défaut est **OpenStreetMap**. On peut basculer sur le plan IGN ou la photo aérienne IGN dans **☰ Plus → Fond de carte**.

Les serveurs publics d'OpenStreetMap sont gérés par des bénévoles. Leur [politique d'usage](https://operations.osmfoundation.org/policies/tiles/) tolère un usage modéré comme nos tests, mais pas un usage intensif. Pour un usage régulier, on hébergera nos propres tuiles OSM (prévu en v0.2, ce qui permettra aussi le hors ligne).

## Utilisation

| Action | Comment |
|---|---|
| Désigner l'objectif | **🎯 Objectif** puis toucher la carte. Ou appui long sur la carte → Objectif. Tout le monde est alerté, avec la distance et le cap affichés en haut |
| Encadrer une zone | **⬚ Zone** → type (bouclage / exclusion / regroupement) → cercle, rectangle ou polygone |
| Poser un point | **📍 Point** (ou appui long) : poste, véhicule, accès, danger, chien, caméra |
| Poste de bouclage | Placer un poste, toucher pour l'affecter à quelqu'un : gris = libre, orange = affecté, vert = la personne est sur place (moins de 20 m) |
| Statut | **⚑ Statut** : en route, en place, engagé, RAS, besoin renfort, terminé |
| Chat | **💬 Chat**, avec des messages rapides préenregistrés |
| Alerte | **Maintenir ALERTE 1,5 s** : alarme plein écran chez tous, avec la position. Toucher de nouveau pour la lever |
| Dossier d'intervention | **☰ Plus → Dossier** : adresse, horaire, objectif, lieux, dangers, équipes, consignes. On y ajoute des photos et des plans, et on peut poser un plan sur la carte |
| Mode discret | **☰ Plus → Mode discret** : écran assombri en rouge |

Les chefs créent et clôturent les missions et modifient le dossier. Tout le monde peut placer des objets ; un objet ne peut être supprimé que par son créateur ou par un chef.

## Tester sans plusieurs téléphones

```bash
npm run simulate -- --url https://localhost:8443 --code <code équipe> --n 4 --lat 45.764 --lon 4.8357
```

Des coéquipiers virtuels (`SIM ALPHA 1`, …) rejoignent la première mission active et tournent autour du point indiqué.

## Développement

```bash
npm test           # tests du serveur (protocole, hub temps réel, intégration HTTP/WebSocket)
```

```
server/src/   serveur GTAK (index, hub temps réel, protocole, API, stockage SQLite, authentification)
server/test/  tests automatisés
client/       application (HTML/CSS/JS, sans étape de compilation)
scripts/      certificats HTTPS, simulateur d'équipe
docs/         analyse, conception, spécification du protocole
data/         (créé au lancement, non versionné) base, fichiers, certificats, codes
```

Documentation : `docs/01-analyse-et-conception.md` (analyse et feuille de route) et `docs/02-protocole-gtak.md` (spécification du protocole).
