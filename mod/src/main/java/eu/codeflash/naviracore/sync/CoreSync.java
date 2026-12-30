package eu.codeflash.naviracore.sync;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import eu.codeflash.naviracore.SharedFolder;

import java.io.IOException;
import java.net.http.HttpResponse;
import java.security.GeneralSecurityException;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;

/**
 * Gleicht direkt mit dem Sync-Server ab, solange kein Launcher verbunden ist, etwa beim Start aus einem anderen Launcher.
 * Eingerichtet wird der Abgleich im Navira Launcher. Schlüssel für Nachrichten und Launcher-Einstellungen überlässt die Mod ihm.
 */
public final class CoreSync {
	private static final long CHECK_MILLIS = 15_000;
	private static final long FAILED_MILLIS = 60_000;

	/** Bestätigt eine Server-ID bei Mojang. */
	public interface Login {
		void join(String serverId) throws IOException, InterruptedException;
	}

	private final String uuid;
	private final String name;
	private final Login login;
	private final BooleanSupplier launcher;
	private SyncServer server;
	private String address = "";
	private String token = "";
	private long rev;
	private String kid = "";

	public CoreSync(String uuid, String name, Login login, BooleanSupplier launcher) {
		this.uuid = uuid.replace("-", "").toLowerCase(java.util.Locale.ROOT);
		this.name = name;
		this.login = login;
		this.launcher = launcher;
	}

	public void start() {
		Thread thread = new Thread(this::run, "NaviraCORE-Sync");
		thread.setDaemon(true);
		thread.start();
	}

	private void run() {
		String last = "";
		while (true) {
			long pause = CHECK_MILLIS;
			try {
				once();
				last = "";
			} catch (InterruptedException e) {
				return;
			} catch (IOException | GeneralSecurityException | RuntimeException e) {
				token = "";
				pause = FAILED_MILLIS;
				// Ein Server, der länger fehlt, soll das Protokoll nicht füllen.
				if (!last.equals(e.toString())) System.err.println("[NaviraCORE] Sync: " + e);
				last = e.toString();
			}
			try {
				Thread.sleep(pause);
			} catch (InterruptedException e) {
				return;
			}
		}
	}

	/** Ein Durchgang. Tut nichts, wenn der Launcher verbunden oder der Abgleich nicht eingerichtet ist. */
	public synchronized boolean once() throws IOException, InterruptedException, GeneralSecurityException {
		String[] access = launcher.getAsBoolean() ? null : SyncStore.access(uuid);
		if (access == null) {
			token = "";
			return false;
		}
		if (!access[0].equals(address)) {
			server = new SyncServer(access[0]);
			address = access[0];
			token = "";
		}
		SyncKey key = new SyncKey(access[1], uuid);
		if (!token.isEmpty()) {
			HttpResponse<byte[]> r = call("GET", "/state", null);
			if (r.statusCode() == 200) remember(SyncServer.json(r));
			else token = "";
		}
		if (token.isEmpty()) signIn();
		return sync(key);
	}

	private void signIn() throws IOException, InterruptedException, GeneralSecurityException {
		String nonce = SyncServer.json(server.request("POST", "/login", null)).get("nonce").getAsString();
		login.join(server.loginHash(nonce));
		HttpResponse<byte[]> r = server.request("POST", "/login", null, "x-nonce", nonce, "x-name", name);
		if (r.statusCode() != 200) throw new IOException("Anmeldung abgelehnt (" + r.statusCode() + ")");
		JsonObject o = SyncServer.json(r);
		token = o.get("token").getAsString();
		remember(o);
	}

	private void remember(JsonObject o) {
		rev = o.get("rev").getAsLong();
		kid = o.get("kid").getAsString();
	}

	private HttpResponse<byte[]> call(String method, String path, byte[] body, String... more) throws IOException, InterruptedException {
		String[] headers = new String[more.length + 2];
		headers[0] = "authorization";
		headers[1] = "Bearer " + token;
		System.arraycopy(more, 0, headers, 2, more.length);
		return server.request(method, path, body, headers);
	}

	/** Dieselben Schritte wie im Launcher (sync-client.ts). */
	private boolean sync(SyncKey key) throws IOException, InterruptedException, GeneralSecurityException {
		SyncStore.State memory = SyncStore.state();
		if (memory != null && (!memory.uuid().replace("-", "").equalsIgnoreCase(uuid) || !memory.kid().equals(key.kid))) memory = null;
		if (memory != null) {
			SyncDoc now = memory.doc().collect(SharedFolder.readAll(), System.currentTimeMillis(), memory.held());
			if (!now.same(memory.doc())) memory = new SyncStore.State(memory.uuid(), memory.kid(), memory.rev(), now, true, memory.held());
		}
		for (int attempt = 0; attempt < 6; attempt++) {
			// Neuer Code oder auf einem anderen PC gelöscht: Das klärt der Nutzer im Launcher.
			if (rev == 0 || !kid.equals(key.kid)) return false;
			SyncDoc theirs;
			if (memory != null && memory.rev() == rev && !memory.dirty()) theirs = memory.doc();
			else {
				HttpResponse<byte[]> r = call("GET", "/sync", null);
				if (r.statusCode() != 200) throw new IOException("Laden fehlgeschlagen (" + r.statusCode() + ")");
				rev = Long.parseLong(r.headers().firstValue("x-sync-rev").orElseThrow());
				kid = r.headers().firstValue("x-sync-kid").orElseThrow();
				if (!kid.equals(key.kid)) return false;
				theirs = SyncDoc.parse(key.open(rev, r.body()));
			}
			SyncDoc merged = memory == null ? theirs : memory.doc().merge(theirs);
			Map<String, JsonElement> local = SharedFolder.readAll();
			Set<String> held = new HashSet<>();
			for (String id : SharedFolder.writeAll(merged.pending(local))) {
				// Was nur der Launcher übernehmen kann, wartet auf ihn, wenn es neu ist.
				SyncDoc.Entry before = memory == null ? null : memory.doc().entries.get(id);
				if (memory != null && memory.held().contains(id) || before == null || !before.value().equals(merged.entries.get(id).value())) held.add(id);
			}
			SyncDoc next = merged.collect(SharedFolder.readAll(), System.currentTimeMillis(), held);
			boolean same = next.same(theirs);
			memory = new SyncStore.State(uuid, key.kid, rev, next, !same, held);
			SyncStore.save(memory);
			if (same) return true;
			HttpResponse<byte[]> r = call("PUT", "/sync", key.seal(rev + 1, next.print()), "x-sync-base", String.valueOf(rev), "x-sync-kid", key.kid);
			if (r.statusCode() == 409) {
				remember(SyncServer.json(r));
				continue;
			}
			if (r.statusCode() != 200) throw new IOException("Speichern fehlgeschlagen (" + r.statusCode() + ")");
			rev = SyncServer.json(r).get("rev").getAsLong();
			SyncStore.save(new SyncStore.State(uuid, key.kid, rev, next, false, held));
			return true;
		}
		throw new IOException("Der Stand auf dem Server ändert sich zu schnell");
	}
}
