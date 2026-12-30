package eu.codeflash.naviracore.sync;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import eu.codeflash.naviracore.SharedFolder;
import eu.codeflash.naviracore.crypto.LocalBox;

import java.io.IOException;
import java.nio.file.Files;
import java.security.GeneralSecurityException;
import java.util.HashSet;
import java.util.Set;

/** Sync-Code und letzter gemeinsamer Stand, verschlüsselt auf diesem PC. Der Launcher nutzt dieselben Dateien (sync-store.ts). */
final class SyncStore {
	record State(String uuid, String kid, long rev, SyncDoc doc, boolean dirty, Set<String> held) {}

	private SyncStore() {
	}

	private static JsonObject load(String name) {
		try {
			return SyncDoc.GSON.fromJson(LocalBox.open(name, Files.readString(SharedFolder.file("keys/" + name + ".box"))), JsonObject.class);
		} catch (IOException | GeneralSecurityException | RuntimeException e) {
			return null;
		}
	}

	/** Adresse des Servers und Code des Accounts, oder null, wenn der Abgleich im Launcher nicht eingerichtet ist. */
	static String[] access(String uuid) {
		JsonObject o = load("codes");
		if (o == null || !o.getAsJsonObject("codes").has(uuid)) return null;
		return new String[] {o.get("server").getAsString(), o.getAsJsonObject("codes").get(uuid).getAsString()};
	}

	static State state() {
		JsonObject o = load("state");
		if (o == null) return null;
		Set<String> held = new HashSet<>();
		o.getAsJsonArray("held").forEach(e -> held.add(e.getAsString()));
		return new State(o.get("uuid").getAsString(), o.get("kid").getAsString(), o.get("rev").getAsLong(),
			SyncDoc.read(o.getAsJsonObject("entries")), o.get("dirty").getAsBoolean(), held);
	}

	static void save(State s) throws IOException, GeneralSecurityException {
		JsonObject o = new JsonObject();
		o.addProperty("uuid", s.uuid);
		o.addProperty("kid", s.kid);
		o.addProperty("rev", s.rev);
		o.add("entries", s.doc.write());
		o.addProperty("dirty", s.dirty);
		JsonArray held = new JsonArray();
		s.held.forEach(held::add);
		o.add("held", held);
		SharedFolder.replace(SharedFolder.file("keys/state.box"), LocalBox.seal("state", o.toString()), true);
	}
}
