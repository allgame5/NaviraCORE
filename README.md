# NaviraCORE

Grundlage aller Navira-Mods. NaviraSOCIALS und NaviraMENUS brauchen sie und bringen sie in ihrer Jar mit; beide bleiben
einzeln und freiwillig. Stecken mehrere Fassungen im `mods`-Ordner, lädt Fabric nur die neueste.

Eine Jar für jedes Minecraft ab 1.21, weil sie keine Klassen von Minecraft benutzt. Die Fabric API ist nicht nötig.

## Was sie übernimmt

- **Einstellungen und Design:** gelten in jeder Instanz, gespeichert in `~/.navira`
- **Schlüssel von NaviraSOCIALS:** Der geheime Schlüssel verlässt die Core-Mod nicht, andere Mods lassen hier ver- und
  entschlüsseln. Auf der Festplatte liegt er nur verschlüsselt.
- **Launcher:** Änderungen im Spiel meldet sie sofort, der Launcher gleicht sie dann mit den anderen PCs ab.

## Für Mods

```java
SettingsFile settings = NaviraCore.settings("meinemod");   // ~/.navira/mods/meinemod.json
settings.flag("sounds", true);
settings.put(Map.of("sounds", false));
settings.refresh();                                        // alle 1–2 Sekunden; true = jemand hat etwas geändert

NaviraCore.design().text("accent", "navira");              // navira, violet, pink, coral, green
```

Namen mit `local.` am Anfang bleiben auf dem PC, alles andere wird abgeglichen. In die `fabric.mod.json` gehört
`"naviracore": ">=1.0.0"` unter `depends`, die Jar kommt nach `META-INF/jars`.

## Sicherheit

- Schlüssel liegen in `~/.navirasocials`, verschlüsselt mit AES-256-GCM. Der Geräteschlüssel dazu liegt getrennt in
  `~/.navira/keys/device.key` und wird nie abgeglichen.
- Das schützt kopierte oder versehentlich weitergegebene Schlüsseldateien. Gegen ein Schadprogramm, das unter demselben
  Benutzer läuft, hilft es nicht: Das kann beide Dateien lesen.
- Offen gespeicherte Schlüssel aus NaviraSOCIALS bis 1.7 werden beim ersten Start umgestellt.
- Der Launcher ist nur vom eigenen PC und nur mit einem Kennwort erreichbar, das für jeden Launcher-Start neu ist.
  Schlüssel gehen nie über diese Leitung.

Das Format der Dateien steht auch im Launcher (`socials-crypto.ts`, `device-key.ts`, `game-link.ts`). Beide Seiten müssen
zusammenpassen.
