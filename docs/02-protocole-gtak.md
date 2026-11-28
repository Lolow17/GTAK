# Protocole GTAK v1

Protocole maison de GTAK. Toute application GTAK (web aujourd'hui, iPhone native demain) parle ce protocole.

- **Transport** : WebSocket sécurisé `wss://<serveur>/ws`, messages texte JSON.
- **Authentification** : cookie `gtak_token` (application web) ou en-tête `Authorization: Bearer <jeton>` (applications natives, outils). Le jeton est obtenu par `POST /api/login`.
- **Forme générale** : un objet JSON avec un champ `t` (type).
- **Coordonnées** : WGS84. Dans les géométries, l'ordre est `[longitude, latitude]` (comme GeoJSON). Dans les positions, les champs sont `lat` et `lon`.
- **Validation** : le serveur rejette tout message mal formé (`{t:"error"}`) et ne conserve que les champs connus.
- **Débit** : 10 messages par seconde en continu, avec des rafales de 40.

## Client → serveur

| `t` | Champs | Effet |
|---|---|---|
| `join` | `missionId` | Rejoint une mission ; le serveur répond par un `snapshot` |
| `leave` | — | Quitte la mission |
| `pos` | `lat`, `lon`, `acc?` (m), `hdg?` (°), `spd?` (m/s) | Ma position, relayée aux autres membres |
| `obj.put` | `obj: {id?, kind, geom, props}` | Crée ou met à jour un objet tactique |
| `obj.del` | `id` | Supprime un objet (son créateur ou un chef) |
| `ack` | `id` | « REÇU » : je confirme avoir pris en compte un objectif |
| `chat` | `text` (≤ 500) | Message dans la mission |
| `status` | `code` | Mon statut : `en_route`, `en_place`, `engage`, `ras`, `renfort`, `termine` |
| `alert` | `on` (bool) | Déclenche ou lève l'alerte (la lever : l'émetteur ou un chef) |
| `ping` | — | Le serveur répond `pong` |

## Serveur → client

| `t` | Contenu |
|---|---|
| `welcome` | `me`, `proto`, `serverTime` |
| `snapshot` | État complet de la mission : `mission`, `objects`, `files`, `chat` (100 derniers), `members`, `trails`, `alert` |
| `pos` | `uid` + position + `ts` |
| `member` | `member: {id, callsign, role, online, pos, status}` |
| `obj` | `obj` (complet), `by` (indicatif), `created` (bool), `moved` (bool : un objectif a changé de position) |
| `ack` | `id`, `uid`, `callsign`, `ts` |
| `obj.del` | `id`, `by` |
| `chat` | `msg: {id, uid, callsign, text, ts}` |
| `alert` | `on`, `uid`, `callsign`, `pos`, `ts` (et `by` à la levée) |
| `mission` | Dossier ou statut de la mission modifié |
| `file` | Nouveau fichier ajouté |
| `error` | `code`, `message` |

## Objets tactiques

| `kind` | Géométrie | `props` |
|---|---|---|
| `objective` | `Point` | `type` (`principal`, `personne`, `vehicule`), `label` (O1, O2…), `note` |
| `marker` | `Point` | `icon` (`point`, `vehicule`, `acces`, `danger`, `chien`, `camera`), `label`, `note` |
| `post` | `Point` | `label` (P1, P2…), `assignee` (id du membre), `note` |
| `zone` | `Circle` ou `Polygon` | `role` (`bouclage`, `exclusion`, `regroupement`), `label`, `note` |
| `overlay` | `Bounds` | `fileId`, `opacity` (0,1 à 1), `label` |

### Suivi en temps réel : ce que le serveur ajoute

- **Trace d'un objectif mobile** (`obj.track`) : à chaque déplacement d'un objectif de plus de 1 m, le serveur ajoute l'ancienne position `{c: [lon, lat], ts}`. Il garde les 30 dernières positions, stockées en base. Le client ne peut pas écrire ce champ.
- **Accusés de réception** (`obj.acks`) : la liste `{uid, callsign, ts}` de ceux qui ont envoyé `ack`. Elle est remise à zéro à chaque déplacement de l'objectif, pour que chacun confirme la nouvelle position. Elle est gardée en mémoire seulement.
- **Traces des membres** (`snapshot.trails`) : `{uid: [[lat, lon, ts], …]}`, soit les 10 dernières minutes (600 points maximum), en mémoire seulement. Elles ne sont jamais écrites sur disque. Ensuite, chaque client prolonge les traces avec les messages `pos`.

Géométries :

```json
{ "type": "Point", "coordinates": [4.8357, 45.764] }
{ "type": "Circle", "center": [4.8357, 45.764], "radius": 50 }
{ "type": "Polygon", "coordinates": [[[4.83, 45.76], [4.84, 45.76], [4.84, 45.77]]] }
{ "type": "Bounds", "sw": [4.83, 45.76], "ne": [4.84, 45.77] }
```

Exemple de désignation d'objectif :

```json
{ "t": "obj.put", "obj": { "id": "6f1c…", "kind": "objective", "geom": { "type": "Point", "coordinates": [4.8361, 45.7644] }, "props": { "label": "OBJECTIF" } } }
```

## API REST

| Méthode et chemin | Rôle | Description |
|---|---|---|
| `POST /api/login` `{callsign, code}` | tous | Le code chef donne le rôle `chef`, le code équipe le rôle `membre`. Renvoie `{user, token}` et le cookie |
| `POST /api/logout` | tous | Révoque le jeton |
| `GET /api/me` | connecté | Utilisateur courant |
| `GET /api/missions` | connecté | Liste des missions |
| `POST /api/missions` `{name, brief?}` | chef | Crée une mission |
| `GET /api/missions/:id` | connecté | Mission et fichiers |
| `PATCH /api/missions/:id` `{name?, brief?, status?}` | chef | Modifie le dossier ; `status: "closed"` clôture la mission |
| `POST /api/missions/:id/files?name=…` (corps brut) | connecté | JPEG, PNG, WebP ou PDF, 20 Mo maximum |
| `GET /api/files/:id` | connecté | Télécharge un fichier |

Champs du dossier (`brief`) : `adresse`, `dateHeure`, `objectif`, `lieux`, `dangers`, `equipes`, `consignes`, `transmissions`.
