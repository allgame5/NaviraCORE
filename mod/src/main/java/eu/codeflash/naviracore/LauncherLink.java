package eu.codeflash.naviracore;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.fabricmc.loader.api.FabricLoader;
import net.fabricmc.loader.api.ModContainer;

/**
 * Leitung zum Navira Launcher, eine JSON-Zeile je Meldung (Gegenstück: game-link.ts). Der Launcher gibt beim Start Port und
 * Kennwort in der Umgebungsvariable NAVIRA_LINK mit. Ohne ihn läuft alles weiter, nur ohne sofortigen Abgleich.
 * Schlüssel und andere Geheimnisse gehen nie über diese Leitung.
 */
final class LauncherLink {
	private static final long RETRY_MILLIS = 15_000;
	private static volatile OutputStream out;
	private static volatile boolean started;
	/** Beendete Verbindungsversuche */
	private static final AtomicInteger attempts = new AtomicInteger();

	private LauncherLink() {
	}

	static boolean connected() {
		return out != null;
	}

	/** Kümmert sich der Launcher um den Abgleich? Kurz nach dem Start baut sich die Leitung vielleicht noch auf. */
	static boolean expected() {
		return out != null || attempts.get() == 0 && started;
	}

	static void start() {
		String link = System.getenv("NAVIRA_LINK");
		if (link == null || !link.matches("\\d{1,5}:[0-9a-f]{64}")) return;
		int port = Integer.parseInt(link.substring(0, link.indexOf(':')));
		String token = link.substring(link.indexOf(':') + 1);
		Thread thread = new Thread(() -> run(port, token), "NaviraCORE-Launcher");
		thread.setDaemon(true);
		started = true;
		thread.start();
	}

	private static void run(int port, String token) {
		while (!Thread.currentThread().isInterrupted()) {
			try (Socket socket = new Socket()) {
				socket.connect(new InetSocketAddress(InetAddress.getLoopbackAddress(), port), 3000);
				BufferedReader in = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
				write(socket.getOutputStream(), hello(token));
				for (String line; (line = in.readLine()) != null;) {
					if ("ready".equals(type(line))) out = socket.getOutputStream();
				}
			} catch (IOException e) {
				// Der Launcher ist zu oder startet gerade neu.
			} finally {
				out = null;
				attempts.incrementAndGet();
			}
			try {
				Thread.sleep(RETRY_MILLIS);
			} catch (InterruptedException e) {
				return;
			}
		}
	}

	private static String type(String line) {
		try {
			return JsonParser.parseString(line).getAsJsonObject().get("t").getAsString();
		} catch (RuntimeException e) {
			return "";
		}
	}

	private static JsonObject hello(String token) {
		JsonObject mods = new JsonObject();
		for (ModContainer mod : FabricLoader.getInstance().getAllMods()) {
			String id = mod.getMetadata().getId();
			if (id.equals("naviracore") || id.equals("navirasocials") || id.equals("naviramenus")) {
				mods.addProperty(id, mod.getMetadata().getVersion().getFriendlyString());
			}
		}
		JsonObject o = new JsonObject();
		o.addProperty("t", "hello");
		o.addProperty("token", token);
		o.add("mods", mods);
		return o;
	}

	/** Sagt dem Launcher, dass sich Einstellungen oder Schlüssel geändert haben, damit er sie gleich abgleicht. */
	static void changed() {
		OutputStream now = out;
		if (now == null) return;
		JsonObject o = new JsonObject();
		o.addProperty("t", "changed");
		try {
			write(now, o);
		} catch (IOException e) {
			out = null;
		}
	}

	private static synchronized void write(OutputStream to, JsonObject message) throws IOException {
		to.write((message + "\n").getBytes(StandardCharsets.UTF_8));
		to.flush();
	}
}
