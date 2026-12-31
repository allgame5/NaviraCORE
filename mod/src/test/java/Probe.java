import eu.codeflash.naviracore.LinkProbe;
import eu.codeflash.naviracore.NaviraCore;
import eu.codeflash.naviracore.SettingsFile;
import eu.codeflash.naviracore.crypto.MessageKeys;
import eu.codeflash.naviracore.sync.CoreSync;
import eu.codeflash.naviracore.sync.Players;

import java.nio.file.Path;
import java.util.Map;
import java.util.UUID;

/** Gegenstelle für launcher/test/java.test.ts: führt einen Schritt mit dem echten Code der Mod aus. */
public final class Probe {
	public static void main(String[] a) throws Exception {
		switch (a[0]) {
			case "open" -> {
				MessageKeys keys = new MessageKeys(Path.of(a[1]), () -> {});
				System.out.println(keys.publicKey());
			}
			case "trust" -> {
				MessageKeys keys = new MessageKeys(Path.of(a[1]), () -> {});
				keys.trust(a[2], a[3]);
				System.out.println(keys.isCurrent(a[2], a[3]));
			}
			case "put" -> NaviraCore.settings(a[1]).put(Map.of(a[2], a[3]));
			case "sync" -> System.out.println(new CoreSync(a[1], a[2], id -> {}, () -> false).once());
			// Zwei Spieler: Ben erkennt Anna, solange sie sich zeigt.
			case "players" -> {
				Players anna = new Players(a[1], "Anna", id -> {}, 100);
				Players ben = new Players(a[1], "Ben", id -> {}, 100);
				UUID known = UUID.fromString(a[2]);
				StringBuilder out = new StringBuilder();
				for (int step = 0; step < 4; step++) {
					for (int i = 0; i < 30; i++) {
						if (step < 3) anna.watch(step != 1);
						else anna.stop();
						ben.watch(false);
						Thread.sleep(50);
					}
					out.append(ben.contains(known)).append(ben.contains(new UUID(1, 2)) ? "!" : "").append(' ');
				}
				ben.stop();
				Thread.sleep(500);
				boolean ended = Thread.getAllStackTraces().keySet().stream().noneMatch(t -> t.getName().equals("NaviraCORE-Players"));
				System.out.println(out.append(ended).append(' ').append(ben.contains(known)));
			}
			case "link" -> {
				LinkProbe.start();
				for (int i = 0; i < 100 && !NaviraCore.launcherConnected(); i++) Thread.sleep(20);
				System.out.println(NaviraCore.launcherConnected());
				SettingsFile settings = NaviraCore.settings("test");
				settings.put(Map.of("x", 1));
				settings.put(Map.of("x", 1)); // unverändert, wird nicht gemeldet
				Thread.sleep(200);
			}
			default -> throw new IllegalArgumentException(a[0]);
		}
	}
}
