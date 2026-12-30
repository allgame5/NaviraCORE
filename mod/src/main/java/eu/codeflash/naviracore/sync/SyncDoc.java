package eu.codeflash.naviracore.sync;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.util.HashMap;
import java.util.Map;
import java.util.Set;

/** Abgeglichene Werte mit dem Zeitpunkt ihrer letzten Änderung. Dieselben Regeln wie im Launcher (sync-doc.ts). */
final class SyncDoc {
	static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();

	record Entry(JsonElement value, long time) {
		boolean same(Entry other) {
			return other != null && time == other.time && value.equals(other.value);
		}
	}

	final Map<String, Entry> entries = new HashMap<>();

	SyncDoc copy() {
		SyncDoc copy = new SyncDoc();
		copy.entries.putAll(entries);
		return copy;
	}

	/** Übernimmt, was sich auf diesem PC geändert hat. Fehlende Werte gelten nicht als gelöscht. */
	SyncDoc collect(Map<String, JsonElement> local, long now, Set<String> skip) {
		SyncDoc next = copy();
		local.forEach((key, value) -> {
			Entry known = entries.get(key);
			if (skip.contains(key) || known != null && known.value.equals(value)) return;
			// Immer neuer als der ersetzte Stand, auch wenn die Uhr dieses PCs nachgeht.
			next.entries.put(key, new Entry(value, Math.max(now, known == null ? 0 : known.time + 1)));
		});
		return next;
	}

	/** Je Einstellung gewinnt die jüngere Änderung. */
	SyncDoc merge(SyncDoc other) {
		SyncDoc out = copy();
		other.entries.forEach((key, theirs) -> {
			Entry mine = out.entries.get(key);
			if (mine == null || theirs.time > mine.time
				|| theirs.time == mine.time && GSON.toJson(theirs.value).compareTo(GSON.toJson(mine.value)) > 0) out.entries.put(key, theirs);
		});
		return out;
	}

	boolean same(SyncDoc other) {
		return entries.size() == other.entries.size() && entries.entrySet().stream().allMatch(e -> e.getValue().same(other.entries.get(e.getKey())));
	}

	Map<String, JsonElement> pending(Map<String, JsonElement> local) {
		Map<String, JsonElement> out = new HashMap<>();
		entries.forEach((key, e) -> {
			if (!e.value.equals(local.get(key))) out.put(key, e.value);
		});
		return out;
	}

	static SyncDoc read(JsonObject entries) {
		SyncDoc doc = new SyncDoc();
		for (Map.Entry<String, JsonElement> e : entries.entrySet()) {
			JsonObject o = e.getValue().getAsJsonObject();
			doc.entries.put(e.getKey(), new Entry(o.get("v"), o.get("t").getAsLong()));
		}
		return doc;
	}

	JsonObject write() {
		JsonObject out = new JsonObject();
		entries.forEach((key, e) -> {
			JsonObject o = new JsonObject();
			o.add("v", e.value);
			o.addProperty("t", e.time);
			out.add(key, o);
		});
		return out;
	}

	static SyncDoc parse(String text) {
		JsonObject o = GSON.fromJson(text, JsonObject.class);
		if (o.get("format").getAsInt() != 1) throw new IllegalStateException("Unbekanntes Format");
		return read(o.getAsJsonObject("entries"));
	}

	String print() {
		JsonObject o = new JsonObject();
		o.addProperty("format", 1);
		o.add("entries", write());
		return o.toString();
	}
}
