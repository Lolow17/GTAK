# GTAK : analyse de TAK (ATAK / iTAK) et proposition d'une version allégée

> Version 0.1, novembre 2026. Projet personnel, version civile.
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

## 3. Proposition : GTAK

### 3.1 Les 5 écrans de l'application iPhone

1. **Carte tactique** : la carte avec l'équipe en temps réel, les zones et l'objectif. Barre d'action en bas, en gros boutons utilisables avec des gants : `OBJECTIF` · `ZONE` · `STATUT` · `ALERTE`.
2. **Dossier d'intervention** (préparation) : objectif, adresse, photos, plan d'étage, accès, véhicules, répartition des équipes, horaires, consignes. Créé à l'avance et partagé au groupe.
3. **Plan intérieur** : une image ou un PDF du plan, sur lequel on place pièces, accès et dangers. Superposable à la carte une fois géoréférencé.
4. **Équipe** : liste des membres, statut, dernière position et fraîcheur, batterie.
5. **Messages** : chat du groupe et messages rapides préenregistrés (« En place », « RAS », « Besoin renfort »…).

### 3.2 Fonctions clés en détail

- **Désigner un objectif en moins de 2 secondes** : appui long sur la carte, puis « Objectif ». Envoi d'un CoT `a-h-G` (hostile) ou d'un type « objectif » dédié, notification avec vibration distincte chez tous, cap et distance affichés en permanence pour chacun.
- **Encadrer une zone** : rectangle, cercle (avec rayon) ou polygone, en 3 couleurs codées (bouclage / exclusion / zone de regroupement), avec un nom et une consigne attachés.
- **Postes de bouclage** : points numérotés (P1, P2…) auxquels on affecte un militaire. Le poste passe au vert quand la personne arrive à moins de X mètres.
- **Alerte urgence** : appui long de 2 secondes (anti-déclenchement accidentel). Position et sirène chez tous, avec la position suivie en continu.
- **Mode discret** : écran sombre rouge ou noir, aucun son, vibrations seules.

### 3.3 Architecture technique

```
 ┌─────────────────────┐      TLS 1.3 + mTLS       ┌──────────────────────────┐
 │ App iOS GTAK        │ ◄──────── CoT ──────────► │ Serveur GTAK             │
 │ Swift / SwiftUI     │                           │ (hébergé en France)      │
 │ MapLibre (hors      │      HTTPS (REST)         │ - relais CoT temps réel  │
 │  ligne) ou MapKit   │ ◄── dossiers, fichiers ─► │ - dossiers d'intervention│
 │ CoreLocation        │                           │ - utilisateurs/groupes   │
 │  (arrière-plan)     │                           │ - PKI / révocation       │
 └─────────────────────┘                           └──────────────────────────┘
            ▲                                                 ▲
            │ compatible CoT : iTAK / ATAK / WinTAK peuvent aussi s'y connecter
```

**Décision structurante : rester compatible avec le protocole CoT.** Cela permet :
- de démarrer **tout de suite** avec iTAK sur un serveur auto-hébergé, avant d'avoir écrit une ligne de code client ;
- de faire cohabiter GTAK avec des unités équipées d'ATAK ou de WinTAK ;
- de réutiliser un format éprouvé au lieu d'en inventer un.

**Choix techniques recommandés**

| Brique | Choix | Pourquoi |
|---|---|---|
| App iOS | Swift / SwiftUI natif | Le GPS en arrière-plan, la batterie, les notifications critiques et le Keychain pour les certificats fonctionnent bien mieux en natif qu'en multiplateforme |
| Carte | MapLibre Native + tuiles IGN (Géoplateforme) | Open source, hors ligne possible, fonds français |
| Serveur V0 | **OpenTAKServer** auto-hébergé | Compatible iTAK, en Python, rapide à monter |
| Serveur V1 | Serveur GTAK dédié (Go ou TypeScript), compatible CoT | Fonctions métier (dossiers, postes, statuts), code maîtrisé et auditable |
| Base de données | PostgreSQL + PostGIS | Géométries des zones, historique |
| Sécurité | PKI interne, mTLS, un certificat par appareil, révocation | Équivalent du modèle TAK |

### 3.4 Contraintes iPhone à anticiper

- **Localisation « Toujours »** et mise à jour en arrière-plan : iOS peut couper l'application. Il faut prévoir des modes d'émission adaptatifs (rapide en intervention, lent en attente).
- **Notifications** : pour qu'une alerte urgence sonne malgré le mode silencieux, il faut l'autorisation *Critical Alerts*, qui se demande à Apple et se justifie.
- **Distribution** : TestFlight pour les essais, puis une app privée via Apple Business Manager ou un déploiement MDM, plutôt que l'App Store public.
- **Batterie** : objectif d'au moins 8 h d'intervention avec un envoi de position toutes les 5 secondes.

---

## 4. Feuille de route proposée

| Phase | Contenu | Résultat |
|---|---|---|
| **0 : Maquette sans code** (1 à 2 semaines) | OpenTAKServer sur un VPS de test, iTAK sur 2 ou 3 iPhones, exercice fictif | Valider les usages réels avec des camarades et lister ce qui manque à iTAK |
| **1 : Serveur GTAK** | Relais CoT TLS, utilisateurs et groupes, PKI, dossiers d'intervention (API) | Serveur que l'on maîtrise ; iTAK peut encore s'y connecter |
| **2 : App iOS MVP** | Carte, positions en temps réel, objectif, zones, alerte, chat | Premier usage en exercice |
| **3 : Préparation de mission** | Dossier d'intervention, plans intérieurs, postes de bouclage, statuts | La vraie valeur ajoutée par rapport à iTAK |
| **4 : Durcissement** | Hors ligne, mode discret, journal RETEX, tests de charge, audit de sécurité | Dossier présentable pour une démarche officielle |

---

## 5. Cadre légal et sécurité (à lire avant de passer au réel)

Pour qu'un outil soit utilisable « pour de vrai » en gendarmerie, il devra passer par :
- **la chaîne SIC / ST(SI)² et la hiérarchie** : un outil opérationnel non validé sur des terminaux personnels n'est pas utilisable en service ;
- **une homologation de sécurité** (référentiel ANSSI / RGS), selon le niveau de sensibilité des données. La préparation d'une domiciliaire peut relever de la *Diffusion Restreinte* ;
- **la protection des données** : un traitement de police relève de la directive « police-justice » (Titre III de la loi Informatique et Libertés). Il faut une analyse d'impact (AIPD) et un encadrement de la conservation des données (positions des militaires, adresses, identités) ;
- **l'hébergement** : en France, idéalement sur l'infrastructure gendarmerie ou un cloud qualifié SecNumCloud. Jamais sur un serveur étranger avec des données réelles ;
- **la cohérence avec l'existant** : il faut vérifier la plateforme et les applications des terminaux NEO en dotation. Une solution qui s'y intègre aura beaucoup plus de chances d'être adoptée.

**Recommandation** : présenter le projet comme un **démonstrateur** construit avec des données fictives. C'est la bonne voie pour le « faire monter ».

---

## 6. Décisions à prendre

1. **Phase 0** : est-ce qu'on commence par monter OpenTAKServer avec iTAK pour tester les usages, avant de coder ?
2. **App iOS** : natif Swift (recommandé) ou multiplateforme (Flutter / React Native) pour viser Android plus tard ?
3. **Serveur** : partir d'OpenTAKServer et l'étendre, ou écrire un serveur GTAK dédié dès la phase 1 ?
4. **Hébergement de test** : sur quelle machine et chez quel hébergeur ?
5. **Liste finale des fonctions du MVP** : valider le tableau de la section 2.

---

### Sources

- tak.gov, produits : https://tak.gov/products
- ATAK-CIV (DoD GitHub, archivé) : https://github.com/deptofdefense/AndroidTacticalAssaultKit-CIV
- TAK Server open source : https://civtak.org/2022/06/28/takserver-pr, ainsi que le wiki CoT XML : https://github.com/TAK-Product-Center/Server/wiki/CoT-XML
- OpenTAKServer : https://pypi.org/project/OpenTAKServer/1.7.12/ et https://www.github.com/brian7704/OpenTAKServer
- FreeTAKServer : https://pypi.org/project/FreeTAKServer/1.7.1/
- iTAK (App Store) : https://apps.apple.com/us/app/itak/id1561656396
