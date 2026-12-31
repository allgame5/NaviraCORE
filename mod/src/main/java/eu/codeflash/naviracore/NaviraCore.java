package eu.codeflash.naviracore;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

import eu.codeflash.naviracore.crypto.MessageKeys;
import eu.codeflash.naviracore.sync.CoreSync;
import eu.codeflash.naviracore.sync.Players;

/**
 * Grundlage aller Navira-Mods: gemeinsame Einstellungen, gemeinsames Aussehen, verschlüsselte Schlüssel und die Verbindung
 * zum Launcher. Nutzt keine Klassen von Minecraft, deshalb läuft dieselbe Datei in jeder Version.
 */
public final class NaviraCore {
	/** Adresse des Servers samt Fingerabdruck, nicht geheim. Dieselbe steht im Launcher in {@code sync-config.ts}. */
	private static final String SERVER = "94.75.223.102:6467#f_6Wyhitce4V6GlmS_2CyJeVWGSvYw8Mqz6CbH2ss2A";
	private static final long PLAYERS_MILLIS = 30_000;

	private static volatile Players players = players("", null);

	private NaviraCore() {
	}

	private static Players players(String name, CoreSync.Login login) {
		String other = System.getenv("NAVIRA_CORE_SERVER");
		return new Players(other == null || other.isEmpty() ? SERVER : other, name, login, PLAYERS_MILLIS);
	}

	static void signedIn(String name, CoreSync.Login login) {
		players = players(name, login);
	}

	/** Wer gerade mit Navira spielt, etwa für ein Logo neben dem Namen. */
	public static Players players() {
		return players;
	}

	/** Einstellungen einer Mod, gespeichert unter {@code ~/.navira/mods/<id>.json}. */
	public static SettingsFile settings(String modId) {
		if (!modId.matches("[a-z0-9_-]{1,64}")) throw new IllegalArgumentException(modId);
		return new SettingsFile("mods/" + modId + ".json");
	}

	/** Aussehen für Launcher und alle Mods. {@code theme}: winter, autumn, bamboo, coral oder city. */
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
