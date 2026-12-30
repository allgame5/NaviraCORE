package eu.codeflash.naviracore;

import java.util.Map;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;

/**
 * Einstellungen, die in jeder Instanz gelten und vom Launcher mit anderen PCs abgeglichen werden.
 * Namen mit „local.“ am Anfang bleiben auf diesem PC, etwa ein Mikrofon.
 */
public final class SettingsFile {
	private final String name;
	private JsonObject known = new JsonObject();
	private long seen;

	SettingsFile(String name) {
		this.name = name;
		refresh();
	}

	/** Gibt es schon gemeinsame Werte? Sonst sollte die Mod ihre bisherigen einmal speichern. */
	public synchronized boolean isEmpty() {
		return known.size() == 0;
	}

	/** Alle ein bis zwei Sekunden aufrufen. {@code true}: Launcher, andere Mod oder andere Instanz hat etwas geändert. */
	public synchronized boolean refresh() {
		long now = SharedFolder.changed(name);
		if (now == seen) return false;
		seen = now;
		JsonObject next = SharedFolder.read(name);
		if (next.equals(known)) return false;
		known = next;
		return true;
	}

	public synchronized boolean flag(String key, boolean fallback) {
		JsonPrimitive v = value(key);
		return v != null && v.isBoolean() ? v.getAsBoolean() : fallback;
	}

	public synchronized int number(String key, int fallback) {
		JsonPrimitive v = value(key);
		return v != null && v.isNumber() ? v.getAsInt() : fallback;
	}

	public synchronized String text(String key, String fallback) {
		JsonPrimitive v = value(key);
		return v != null && v.isString() ? v.getAsString() : fallback;
	}

	private JsonPrimitive value(String key) {
		JsonElement v = known.get(key);
		return v instanceof JsonPrimitive p ? p : null;
	}

	/** Speichert Schalter, Zahlen und Texte. Geschrieben wird nur, was sich geändert hat, alles andere bleibt. */
	public synchronized void put(Map<String, ?> values) {
		JsonObject changed = new JsonObject();
		values.forEach((key, value) -> {
			JsonPrimitive v = value instanceof Boolean b ? new JsonPrimitive(b) : value instanceof Number n ? new JsonPrimitive(n) : new JsonPrimitive(String.valueOf(value));
			if (!v.equals(known.get(key))) changed.add(key, v);
		});
		if (changed.size() == 0) return;
		SharedFolder.change(name, changed);
		changed.entrySet().forEach(e -> known.add(e.getKey(), e.getValue()));
		LauncherLink.changed();
	}
}
