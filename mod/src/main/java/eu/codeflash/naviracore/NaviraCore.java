package eu.codeflash.naviracore;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

import eu.codeflash.naviracore.crypto.MessageKeys;

/**
 * Grundlage aller Navira-Mods: gemeinsame Einstellungen, gemeinsames Aussehen, verschlüsselte Schlüssel und die Verbindung
 * zum Launcher. Nutzt keine Klassen von Minecraft, deshalb läuft dieselbe Datei in jeder Version.
 */
public final class NaviraCore {
	private NaviraCore() {
	}

	/** Einstellungen einer Mod, gespeichert unter {@code ~/.navira/mods/<id>.json}. */
	public static SettingsFile settings(String modId) {
		if (!modId.matches("[a-z0-9_-]{1,64}")) throw new IllegalArgumentException(modId);
		return new SettingsFile("mods/" + modId + ".json");
	}

	/** Aussehen für Launcher und alle Mods. {@code accent}: navira, violet, pink, coral oder green. */
	public static SettingsFile design() {
		return new SettingsFile("design.json");
	}

	/** Schlüssel für die Nachrichten eines Minecraft-Accounts. Fehlt er noch, wird er angelegt. */
	public static MessageKeys messageKeys(String accountId) throws IOException {
		Path home = Path.of(System.getProperty("user.home"));
		Path now = home.resolve(".navirasocials");
		// Vor der Umbenennung hieß der Ordner .navirasozials. Wer ihn hat, behält seinen Schlüssel und seinen Verlauf.
		Path before = home.resolve(".navirasozials");
		return new MessageKeys((!Files.exists(now) && Files.exists(before) ? before : now).resolve(accountId), LauncherLink::changed);
	}

	/** Ist der Navira Launcher gerade mit diesem Spiel verbunden? */
	public static boolean launcherConnected() {
		return LauncherLink.connected();
	}
}
