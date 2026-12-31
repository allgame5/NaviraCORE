# NaviraCORE

Das Herz aller Navira-Mods: gemeinsame Einstellungen, gemeinsames Design, verschlüsselte Schlüssel und Sync.
NaviraSOCIALS bringt die Core-Mod in seiner Jar mit, NaviraMENUS braucht sie als eigene Mod daneben. In den Instanzen des
Navira Launchers ist sie immer dabei, SOCIALS und MENUS bleiben freiwillig.

```
 NaviraSOCIALS ─┐
 NaviraMENUS   ─┼─ NaviraCORE (Mod) ──── Navira Launcher
 weitere Mods  ─┘        │                     │
                         └──── Sync-Server ────┘
```

| Ordner | Inhalt |
| --- | --- |
| `mod/` | die Fabric-Mod, eine Jar für jedes Minecraft ab 1.21, ohne Fabric API |
| `server/` | der Sync-Server, unabhängig vom Server von NaviraSOCIALS |
| `launcher/` | Modul für den Launcher, dort als Kopie unter `src/main/naviracore` |

Mod und Launcher teilen sich den Ordner `~/.navira`. Ist der Launcher offen, gleicht er ab und die Mod meldet ihm jede
Änderung sofort. Ist er zu, spricht die Mod selbst mit dem Sync-Server und macht dort weiter, wo er aufgehört hat.

## Sync-Server starten

Braucht Docker und einen freien Port, voreingestellt 6467. Er belegt höchstens 512 MB RAM.

```
cd server
docker compose up -d --build
docker compose logs core | grep Adresse
```

Die Adresse sieht so aus: `94.75.223.102:6467#YatUN8ZH…`. Sie gehört im Launcher in `src/main/services/sync.ts` bei
`CORE_SERVER`. Der Teil hinter dem `#` ist der Fingerabdruck des Servers und nicht geheim. Anderer Port: `CORE_PORT` und
`PUBLIC_ADDRESS` in `server/.env`.

**Sichere das Docker-Volume `data`.** Geht der Serverschlüssel darin verloren, brauchen alle eine neue Adresse.

Neue Version des Servers einspielen, alle Daten bleiben erhalten:

```
git pull
cd server && docker compose up -d --build
```

## Was abgeglichen wird

| Datei in `~/.navira` | Inhalt |
| --- | --- |
| `design.json` | `theme`: `winter`, `autumn`, `bamboo`, `coral` oder `city` |
| `mods/<mod>.json` | Einstellungen einer Mod |
| `minecraft.json` | gemeinsame `options.txt`, vom Launcher vor dem Start eingetragen |
| `keys/` | Geräteschlüssel, Sync-Code und letzter Stand; bleibt auf dem PC |

Dazu kommen die Schlüssel von NaviraSOCIALS, damit jeder PC alle Nachrichten lesen kann, und einige Einstellungen des
Launchers. Je Einstellung gewinnt die jüngere Änderung. Ein neuer PC übernimmt zuerst alles vom Server.

## Schnittstelle für Mods

```java
SettingsFile settings = NaviraCore.settings("meinemod");   // ~/.navira/mods/meinemod.json
settings.flag("sounds", true);
settings.put(Map.of("sounds", false));
settings.refresh();                                        // alle 1–2 Sekunden; true = jemand hat etwas geändert

NaviraCore.design().text("theme", "winter");               // gemeinsames Design
NaviraCore.messageKeys(accountUuid);                       // ver- und entschlüsselt Nachrichten

NaviraCore.players().watch(true);                          // in jedem Tick auf einem Server; true = sich selbst zeigen
NaviraCore.players().contains(uuid);                       // spielt dieser Spieler gerade mit Navira? (ab 1.1.0)
```

Namen mit `local.` am Anfang bleiben auf dem PC, alles andere wird abgeglichen. In die `fabric.mod.json` gehört
`"naviracore": ">=1.0.0"` unter `depends`, die Jar aus dem Release kommt beim Bauen nach `META-INF/jars`. Bringen mehrere
Mods sie mit, lädt Fabric nur die neueste.

## Sicherheit

- **Sync:** Ende-zu-Ende verschlüsselt mit AES-256-GCM. Der Schlüssel entsteht aus dem Sync-Code (120 Bit Zufall), den der
  Server nie sieht. Ohne Code und ohne einen verbundenen PC sind die Daten auf dem Server verloren.
- **Verbindung:** nur TLS 1.3, geprüft über den Fingerabdruck in der Adresse. Die Anmeldung läuft über Mojang, der Zugang
  zum Minecraft-Konto geht nie an den Sync-Server.
- **Wer mit Navira spielt:** Für das Logo neben dem Namen merkt sich der Server im Arbeitsspeicher, wer sich in den letzten
  90 Sekunden gemeldet hat. Er gibt nur Prüfsummen der Spieler heraus und erfährt weder den Minecraft-Server noch, wen man
  dort sieht. Wer sein Logo ausschaltet, steht nicht in der Liste.
- **Auf dem PC:** Schlüssel liegen verschlüsselt in `~/.navirasocials`, der Geräteschlüssel dazu getrennt in
  `~/.navira/keys`. Das schützt kopierte oder versehentlich weitergegebene Schlüsseldateien. Gegen ein Schadprogramm, das
  unter demselben Benutzer läuft, hilft es nicht.
- **Leitung zum Launcher:** nur auf dem eigenen PC und nur mit einem Kennwort, das bei jedem Launcher-Start neu ist.
  Schlüssel gehen nie darüber.
- Die Verschlüsselung ist automatisch getestet, aber nicht von externen Fachleuten geprüft.

## Entwickeln

Ändert sich ein Format, müssen `mod/` und `launcher/` zusammenpassen. `launcher/test/java.test.ts` prüft das bei jedem Push.

Eine neue Version: `mod_version` in `mod/gradle.properties` erhöhen und auf `main` hochladen, der Build legt dann
das Release an. Danach in den Mods `core_version` anheben. Im Launcher `src/main/naviracore/` durch den Inhalt von `launcher/`
ohne `test/` ersetzen und die Version in `.github/workflows/build.yml` anpassen.

Server lokal testen: `cd server && TLS=0 ALLOW_OFFLINE=1 npm start`. `ALLOW_OFFLINE` nie öffentlich verwenden, damit kann
sich jeder als jeder ausgeben.
