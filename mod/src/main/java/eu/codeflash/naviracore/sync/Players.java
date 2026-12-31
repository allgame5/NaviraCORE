package eu.codeflash.naviracore.sync;

import eu.codeflash.naviracore.crypto.Crypto;

import java.io.IOException;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Weiß, welche Spieler gerade mit Navira spielen. Der Server verrät dazu nur Prüfsummen: Damit lässt sich ein Spieler
 * wiedererkennen, den man ohnehin sieht, aber niemand auslesen. Umgekehrt erfährt der Server nicht, wen man sieht.
 *
 * <p>Die Verbindung besteht nur, solange eine Mod {@link #watch} aufruft. Danach endet der Thread von selbst.
 */
public final class Players {
	private static final long LEASE_MILLIS = 10_000;
	private static final long FIRST_FAILED_MILLIS = 30_000;
	private static final long LAST_FAILED_MILLIS = 300_000;
	private static final int MOST_KNOWN = 5000;

	private final String address;
	private final String name;
	private final CoreSync.Login login;
	private final long pollMillis;

	private final Map<UUID, Long> known = new ConcurrentHashMap<>();
	private volatile long[] keys = new long[0];
	private SyncServer server;
	private String token = "";
	private String tag = "";

	private Thread thread;
	private long until;
	private boolean show;

	/** Ohne Anmeldung ({@code login} fehlt) bleibt die Liste leer. */
	public Players(String address, String name, CoreSync.Login login, long pollMillis) {
		this.address = address;
		this.name = name;
		this.login = login;
		this.pollMillis = pollMillis;
	}

	/** Spielt dieser Spieler gerade mit Navira? Schnell genug für jedes Bild. */
	public boolean contains(UUID player) {
		long[] now = keys;
		if (now.length == 0 || player == null) return false;
		Long key = known.get(player);
		if (key == null) {
			if (known.size() >= MOST_KNOWN) known.clear();
			known.put(player, key = key(player));
		}
		return Arrays.binarySearch(now, key) >= 0;
	}

	/**
	 * Regelmäßig aufrufen, solange die Liste gebraucht wird, etwa in jedem Tick auf einem Server.
	 *
	 * @param show ob andere sehen dürfen, dass man selbst mit Navira spielt
	 */
	public synchronized void watch(boolean show) {
		if (login == null) return;
		until = System.nanoTime() + LEASE_MILLIS * 1_000_000;
		if (this.show != show) {
			this.show = show;
			notifyAll();
		}
		if (thread == null) {
			thread = new Thread(this::run, "NaviraCORE-Players");
			thread.setDaemon(true);
			thread.start();
		}
	}

	/** Sofort aufhören und sich abmelden. */
	public synchronized void stop() {
		until = System.nanoTime();
		notifyAll();
	}

	private synchronized boolean wanted() {
		return until - System.nanoTime() > 0;
	}

	private void run() {
		long failed = 0;
		String last = "";
		while (true) {
			boolean shown;
			boolean on;
			synchronized (this) {
				on = wanted();
				shown = show && on;
			}
			try {
				if (on || !token.isEmpty()) ask(shown);
				failed = 0;
				last = "";
			} catch (InterruptedException e) {
				return;
			} catch (IOException | GeneralSecurityException | RuntimeException e) {
				token = "";
				failed = failed == 0 ? FIRST_FAILED_MILLIS : Math.min(LAST_FAILED_MILLIS, failed * 2);
				if (!last.equals(e.toString())) System.err.println("[NaviraCORE] Spielerliste: " + e);
				last = e.toString();
			}
			synchronized (this) {
				if (!on) {
					// Inzwischen kann wieder jemand gefragt haben, dann geht es weiter.
					if (!wanted()) {
						keys = new long[0];
						tag = "";
						thread = null;
						return;
					}
					continue;
				}
				long end = System.nanoTime() + (failed > 0 ? failed : pollMillis) * 1_000_000;
				try {
					// Früher weiter, wenn sich die Einstellung ändert oder niemand mehr fragt.
					while (wanted() && (failed > 0 || (show && wanted()) == shown)) {
						long left = Math.min(end, until) - System.nanoTime();
						if (end - System.nanoTime() <= 0) break;
						wait(Math.max(1, left / 1_000_000));
					}
				} catch (InterruptedException e) {
					return;
				}
			}
		}
	}

	private void ask(boolean shown) throws IOException, InterruptedException, GeneralSecurityException {
		if (server == null) server = new SyncServer(address);
		HttpResponse<byte[]> r = token.isEmpty() ? null : request(shown);
		if (r == null || r.statusCode() == 401) {
			token = "";
			if (!shown && !wanted()) return;
			token = server.signIn(name, login).get("token").getAsString();
			r = request(shown);
		}
		if (r.statusCode() == 204) return;
		if (r.statusCode() != 200) throw new IOException("Antwort " + r.statusCode() + (r.statusCode() == 404 ? ", der Server ist noch nicht aktualisiert" : ""));
		ByteBuffer body = ByteBuffer.wrap(r.body());
		long[] next = new long[body.remaining() / 8];
		for (int i = 0; i < next.length; i++) next[i] = body.getLong();
		Arrays.sort(next);
		keys = next;
		tag = r.headers().firstValue("x-tag").orElse("");
	}

	private HttpResponse<byte[]> request(boolean shown) throws IOException, InterruptedException {
		return server.request("POST", "/players", null, "authorization", "Bearer " + token, "x-show", shown ? "1" : "0", "x-have", tag.isEmpty() ? "-" : tag);
	}

	/** Muss exakt so auch im Server stehen (app.js, playerKey). */
	private static long key(UUID player) {
		try {
			String id = player.toString().replace("-", "").toLowerCase(Locale.ROOT);
			return ByteBuffer.wrap(MessageDigest.getInstance("SHA-256").digest(Crypto.utf8("naviracore|player|" + id))).getLong();
		} catch (GeneralSecurityException e) {
			throw new IllegalStateException(e);
		}
	}
}
