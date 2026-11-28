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
| Désigner un objectif | **🎯 Objectif** → type (principal, personne, véhicule) → **toucher la carte**, **sur ma position**, ou **🧭 pointer**. Raccourci : appui long sur la carte. Les objectifs sont numérotés O1, O2… |
| Pointer un objectif | **🧭 Pointer** : tenir le téléphone à plat, le haut vers l'objectif, **figer le cap**, puis choisir la distance estimée (10 m à 500 m ou saisie). La visée s'affiche sur la carte avant validation. Sans boussole (PC), on saisit le cap |
| Accusé « REÇU » | Chez les autres, une carte « Nouvel objectif » s'affiche avec un bouton **REÇU**. Le bandeau affiche ✔ 2/3, soit le nombre de confirmations sur le nombre attendu. La fiche de l'objectif dit qui a confirmé |
| Guidage | Le bandeau donne la distance et le cap de l'objectif guidé ; **‹ ›** passe d'un objectif à l'autre. **🧭** active la boussole : la flèche indique alors où se tourner. La **ligne de visée** relie ma position à l'objectif |
| Objectif mobile | Toucher l'objectif → **Mettre à jour la position** (carte, ma position, pointer). Sa trajectoire s'affiche en pointillés rouges, avec la direction et la vitesse estimées et le temps écoulé depuis la dernière observation |
| Suivre un camarade | Toucher son point → **👁 Suivre** : la carte reste centrée sur lui (✕ pour arrêter). Le bouton **◎** suit ma propre position |
| Fraîcheur des positions | Point bleu : position de moins de 20 s. Orange : 20 à 60 s, avec l'âge affiché. Gris : perdu ou hors ligne. Les **traces** montrent les 10 dernières minutes de déplacement |
| Cadence | **☰ Plus → Suivi** : cadence *Normale* (toutes les 3 à 15 s), ou *Intervention*, soit un envoi chaque seconde (consomme plus de batterie). On y active aussi les traces et la ligne de visée |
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
