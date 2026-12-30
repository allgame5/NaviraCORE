import eu.codeflash.naviracore.CoreEntry;
import eu.codeflash.naviracore.NaviraCore;
import eu.codeflash.naviracore.SettingsFile;
import eu.codeflash.naviracore.crypto.MessageKeys;
import eu.codeflash.naviracore.sync.CoreSync;

import java.nio.file.Path;
import java.util.Map;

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
			case "link" -> {
				new CoreEntry().onInitializeClient();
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
