# GTAK : analyse de TAK et choix de conception

> Version 0.2, novembre 2026. Projet personnel, version civile.
> **GTAK est un développement 100 % maison.** Il n'utilise aucun code, aucune application, aucun serveur ni aucun protocole TAK. L'analyse ci-dessous sert uniquement à comprendre les principes, que nous réimplémentons à notre façon.
> Tant que le projet n'est pas validé par la chaîne SIC et homologué, **aucune donnée opérationnelle réelle** (adresses, identités, plans de domiciles réels) ne doit y entrer. On travaille sur des données fictives et sur des exercices.

---

## 1. Fonctionnement de TAK

### 1.1 Les composants

```
 iPhone (iTAK)      Android (ATAK)      PC (WinTAK)      Web / C2
       \                 |                  |               /
        \________ TLS (mTLS, certificats clients) _______/
                         |
                   ┌─────────────┐
                   │ TAK Server  │  relais des messages CoT, missions (Data Sync),
                   │             │  data packages, utilisateurs/groupes, historique
                   └─────────────┘
```

| Composant | Rôle | Disponibilité |
|---|---|---|
| **ATAK-CIV** (Android) | Le client de référence, le plus complet, avec une architecture de plugins | Code source publié sur GitHub par le DoD en 2020. Le dépôt est archivé (lecture seule) depuis mai 2025. |
| **iTAK** (iOS) | Client iPhone, plus léger qu'ATAK | Gratuit sur l'App Store, **code fermé**, aucun plugin possible |
| **WinTAK** | Client Windows (PC de commandement) | Distribué via tak.gov |
| **TAK Server** | Serveur central | Code ouvert depuis 2022 (dépôt `TAK-Product-Center/Server`), sous une licence spécifique |
| **Serveurs communautaires** | Alternatives légères à TAK Server | **OpenTAKServer** (Python, compatible ATAK, iTAK et WinTAK) et **FreeTAKServer** (Python, licence EPL-2.0) |

### 1.2 Le cœur du système : le protocole CoT (Cursor on Target)

Tout passe par un seul format de message, le **CoT**. Une position, un objectif, une zone, une alerte ou un message de chat sont tous des « événements » CoT.

```xml
<event version="2.0" uid="GEND-ALPHA-1" type="a-f-G-U-C"
       time="2026-11-27T20:00:00Z" start="2026-11-27T20:00:00Z"
       stale="2026-11-27T20:02:00Z" how="m-g">
  <point lat="48.8566" lon="2.3522" hae="35" ce="5" le="10"/>
  <detail>
    <contact callsign="ALPHA 1"/>
    <__group name="Cyan" role="Team Lead"/>
    <track course="90" speed="1.2"/>
  </detail>
</event>
```

- **`uid`** : identifiant unique de l'objet. Un nouveau message portant le même uid met l'objet à jour.
- **`type`** : nature de l'objet, sous forme d'arborescence. Par exemple `a-f-G-U-C` = atom / ami (friendly) / sol / unité / combat. `a-h-…` désigne un hostile, `u-d-r` un rectangle dessiné, `u-d-f` une forme libre, `b-t-f` un message de chat, `b-a-o-tbl` une alerte d'urgence.
- **`time` / `start` / `stale`** : date d'émission, début de validité et date de péremption. Quand `stale` est dépassée, l'icône devient grise ou disparaît. C'est ce qui donne le « temps réel ».
- **`point`** : WGS84 (lat, lon), altitude (hae) et précision (ce/le).
- **`detail`** : partie extensible où l'on met ce que l'on veut (indicatif, équipe, cap, liens, pièces jointes…).

Les messages circulent en XML, ou en Protobuf (« TAK Protocol v1 ») pour économiser la bande passante, par :
- **TCP/TLS vers le serveur** (ports usuels : 8089 en TLS, 8087 en clair). C'est le mode utilisé en 4G.
- **Multicast UDP en réseau local** (SA 239.2.3.1:6969), sans serveur. Peu utilisable sur iPhone et en 4G.

### 1.3 Les fonctions serveur importantes

- **Relais SA (Situational Awareness)** : chaque client envoie sa position toutes les N secondes, et le serveur la redistribue aux membres du même groupe.
- **Groupes / canaux** : cloisonnement de qui voit quoi.
- **Missions / Data Sync** : un « dossier partagé » vivant (marqueurs, zones, fichiers, logs) auquel on s'abonne. **C'est exactement le concept d'une préparation de domiciliaire.**
- **Data packages** : archives ZIP (cartes, images, marqueurs, configuration) que l'on pousse aux clients.
- **Sécurité** : mTLS avec un certificat client par appareil, ce qui permet la révocation individuelle.
- **Historique** : stockage des CoT, utile pour le rejeu et le RETEX.

### 1.4 Ce qui rend ATAK lourd

ATAK a été conçu pour l'armée : symbologie MIL-STD-2525, appui feu (CAS 9-lines, tir indirect), MEDEVAC 9-lines, vidéo de drone (KLV/MISB), outils balistiques, analyse de terrain (MNT, lignes de vue, profils), intégration de radios tactiques, des dizaines de plugins, etc. Pour une unité de gendarmerie, environ 80 % de ces fonctions ne servent pas et compliquent l'interface sous stress.

---

## 2. Tri des fonctionnalités pour un usage gendarmerie

| Fonction ATAK | Décision | Justification |
|---|---|---|
| Position temps réel de l'équipe (SA) | ✅ **Garder, cœur** | « Voir mes camarades en direct » |
| Fond de carte (plan, satellite) + cartes hors ligne | ✅ Garder | Plan IGN, orthophoto, cache hors ligne de la zone d'opération |
| Marqueurs / points | ✅ Garder, simplifié | Une dizaine d'icônes métier au lieu de milliers de symboles militaires |
| Dessin de zones (cercle, rectangle, polygone) | ✅ **Garder, cœur** | Périmètre, zone d'exclusion, bouclage |
| Désignation rapide d'objectif | ✅ **Garder et améliorer** | Appui long, puis « OBJECTIF », alerte et vibration chez tout le monde |
| Missions / Data Sync | ✅ **Garder, cœur** | Devient le « Dossier d'intervention » |
| Chat texte | ✅ Garder | Messages courts, plus des messages préenregistrés |
| Alerte urgence (« 911 ») | ✅ Garder | Bouton militaire en difficulté, avec position |
| Pièces jointes (photos) | ✅ Garder | Photo de façade, accès, véhicule |
| Mesure distance / azimut | ✅ Garder, simplifié | Une seule règle |
| Rejeu / historique | ⚠️ Option | Utile pour le RETEX, mais très sensible (RGPD et traçabilité des personnels) |
| Plans intérieurs / étages | ➕ **Ajouter** | Absent ou faible dans iTAK, alors que c'est essentiel pour une domiciliaire |
| Assignation de postes (« qui va où ») | ➕ **Ajouter** | Répartition des équipes sur les points de bouclage |
| Statuts rapides (En place / Engagé / Terminé) | ➕ **Ajouter** | Plus rapide que le chat |
| Symbologie MIL-STD-2525 complète | ❌ Enlever | Remplacée par une symbologie simple |
| Appui feu, CAS, balistique | ❌ Enlever | Hors besoin |
| MEDEVAC 9-lines militaire | ❌ Enlever | Éventuellement remplacé par un bilan secouriste simplifié |
| Vidéo drone KLV, radios tactiques | ❌ Enlever (V1) | À réévaluer plus tard si l'unité a des drones |
| Analyse de terrain (MNT, ligne de vue) | ❌ Enlever | Peu utile en milieu urbain |
| Multicast maillé sans serveur | ❌ Enlever | Mal supporté sur iOS ; on utilise la 4G et le serveur |
| Écosystème de plugins | ❌ Enlever | Remplacé par des fonctions métier intégrées |

---

## 3. Ce que GTAK reprend des principes, et comment

| Principe observé dans TAK | Réalisation GTAK (maison) |
|---|---|
| Un format unique de message (CoT XML) | **Protocole GTAK v1** : messages JSON sur WebSocket (voir `02-protocole-gtak.md`) |
| `uid` stable : renvoyer le même uid met l'objet à jour | Chaque objet tactique a un `id` ; un `obj.put` avec le même id le met à jour |
| `stale` : un objet ou une position expire | Une position datée de plus de 60 s s'affiche grisée ; un membre déconnecté garde sa dernière position, en gris |
| Serveur relais + groupes | Serveur GTAK : relais par **mission** (cloisonnement), seuls les membres d'une mission reçoivent ses messages |
| Missions / Data Sync | **Dossier d'intervention** : fiche de préparation + objets + photos/plans + chat, synchronisés en direct |
| Data packages | Envoi de photos, plans et PDF dans la mission, et superposition d'un plan sur la carte |
| Certificats clients (mTLS) | V1 : HTTPS avec notre propre autorité de certification + code d'équipe / code chef + jeton par appareil. V2 : certificat par appareil |

## 4. Architecture actuelle (v0.1)

```
 iPhone (Safari / écran d'accueil)      PC du poste de commandement (navigateur)
              \                                    /
               \_____ HTTPS + WebSocket (wss) ____/
                              |
                ┌───────────────────────────┐
                │ Serveur GTAK (Node.js)    │
                │ - API REST (connexion,    │
                │   missions, fichiers)     │
                │ - Hub temps réel (wss)    │
                │ - SQLite intégré          │
                │ - Fichiers : data/files   │
                └───────────────────────────┘
```

- **Serveur** : Node.js, avec deux dépendances seulement (`ws` et `leaflet`, ce dernier servi en local). La base SQLite est intégrée à Node : aucun logiciel tiers à installer.
- **Application** : application web installable sur l'écran d'accueil de l'iPhone, qui fonctionne aussi sur PC.
- **Pourquoi une application web d'abord** : une application iPhone native (Swift) ne peut se compiler que sur un Mac avec Xcode. L'application web teste tout dès aujourd'hui avec **le même protocole**. L'application native viendra ensuite, branchée sur le même serveur.
- **Limite connue de l'application web sur iPhone** : quand l'écran est verrouillé ou que Safari passe en arrière-plan, la position n'est plus envoyée. L'application garde l'écran allumé pendant une mission (Wake Lock). L'app native Swift supprimera cette limite (localisation en arrière-plan).

## 5. Feuille de route

| Étape | Contenu | État |
|---|---|---|
| v0.1 | Serveur GTAK, application web : carte (OpenStreetMap par défaut, IGN plan et photo en option), équipe en direct, objectif, zones (bouclage / exclusion / regroupement), postes affectés, marqueurs, statuts, chat et messages rapides, alerte, dossier d'intervention, photos et plans superposés, mode discret | ✅ Fait |
| v0.2 | Serveur de tuiles OpenStreetMap maison (cartes hors ligne, sans dépendre des serveurs OSM), historique et rejeu pour le RETEX, export PDF du dossier | À faire |
| v0.3 | Application iPhone native (Swift) : localisation en arrière-plan, notifications critiques | À faire (nécessite un Mac) |
| v0.4 | Comptes individuels gérés par un administrateur, certificat par appareil, révocation, effacement à distance | À faire |
| v1.0 | Hébergement, durcissement, audit de sécurité, dossier de présentation | À faire |

## 6. Cadre légal et sécurité (à lire avant de passer au réel)

Pour qu'un outil soit utilisable « pour de vrai » en gendarmerie, il devra passer par :
- **la chaîne SIC / ST(SI)² et la hiérarchie** : un outil opérationnel non validé sur des terminaux personnels n'est pas utilisable en service ;
- **une homologation de sécurité** (référentiel ANSSI / RGS), selon le niveau de sensibilité des données. La préparation d'une domiciliaire peut relever de la *Diffusion Restreinte* ;
- **la protection des données** : un traitement de police relève de la directive « police-justice » (Titre III de la loi Informatique et Libertés). Il faut une analyse d'impact (AIPD) et un encadrement de la conservation des données (positions des militaires, adresses, identités) ;
- **l'hébergement** : en France, idéalement sur l'infrastructure gendarmerie ou un cloud qualifié SecNumCloud. Jamais sur un serveur étranger avec des données réelles ;
- **la cohérence avec l'existant** : il faut vérifier la plateforme et les applications des terminaux NEO en dotation. Une solution qui s'y intègre aura beaucoup plus de chances d'être adoptée.

**Recommandation** : présenter le projet comme un **démonstrateur** construit avec des données fictives. C'est la bonne voie pour le « faire monter ».

---

### Sources

- tak.gov, produits : https://tak.gov/products
- ATAK-CIV (DoD GitHub, archivé) : https://github.com/deptofdefense/AndroidTacticalAssaultKit-CIV
- TAK Server open source : https://civtak.org/2022/06/28/takserver-pr, ainsi que le wiki CoT XML : https://github.com/TAK-Product-Center/Server/wiki/CoT-XML
- OpenTAKServer : https://pypi.org/project/OpenTAKServer/1.7.12/ et https://www.github.com/brian7704/OpenTAKServer
- FreeTAKServer : https://pypi.org/project/FreeTAKServer/1.7.1/
- iTAK (App Store) : https://apps.apple.com/us/app/itak/id1561656396
