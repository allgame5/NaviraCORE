package eu.codeflash.naviracore;

import java.io.IOException;
import java.io.Reader;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

/**
 * Der gemeinsame Ordner aller Navira-Mods und des Launchers, normalerweise {@code ~/.navira}. Hier gelten die Einstellungen
 * für jede Instanz, und der Launcher gleicht sie mit anderen PCs ab. Aufbau: siehe README des Launchers.
 */
public final class SharedFolder {
	private static final Pattern FILE = Pattern.compile("(design|minecraft|mods/[a-z0-9_-]{1,64})\\.json");
	private static final String LOCAL = "local.";
	private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();

	private SharedFolder() {
	}

	public static Path file(String name) {
		String custom = System.getenv("NAVIRA_SHARED_DIR");
		return (custom == null || custom.isBlank() ? Path.of(System.getProperty("user.home"), ".navira") : Path.of(custom)).resolve(name);
	}

	/** Leer, wenn es die Datei noch nicht gibt oder sie nicht lesbar ist. */
	static JsonObject read(String name) {
		Path file = file(name);

		if (Files.isRegularFile(file)) {
			try (Reader reader = Files.newBufferedReader(file)) {
				JsonObject values = GSON.fromJson(reader, JsonObject.class);
				return values == null ? new JsonObject() : values;
			} catch (IOException | RuntimeException e) {
				System.err.println("[NaviraCORE] " + file + " nicht lesbar: " + e);
			}
		}

		return new JsonObject();
	}

	/** Ändert nur die genannten Werte. Was andere Mods oder Instanzen geschrieben haben, bleibt. */
	static void change(String name, JsonObject values) {
		Path file = file(name);

		try {
			JsonObject all = read(name);

			for (Map.Entry<String, JsonElement> entry : values.entrySet()) {
				all.add(entry.getKey(), entry.getValue());
			}

			replace(file, GSON.toJson(all), false);
		} catch (IOException e) {
			System.err.println("[NaviraCORE] " + file + " nicht gespeichert: " + e);
		}
	}

	/** Ersetzt eine Datei in einem Schritt. secret: nur für diesen Benutzer lesbar. */
	public static void replace(Path file, String content, boolean secret) throws IOException {
		Files.createDirectories(file.getParent());
		// Temporäre Dateien legt Java von sich aus nur für diesen Benutzer lesbar an.
		Path temp = Files.createTempFile(file.getParent(), "navira", ".tmp");
		try {
			Files.writeString(temp, content);
			if (!secret && Files.getFileStore(temp).supportsFileAttributeView("posix")) {
				Files.setPosixFilePermissions(temp, PosixFilePermissions.fromString("rw-r--r--"));
			}
			move(temp, file);
		} finally {
			Files.deleteIfExists(temp);
		}
	}

	/** Unter Windows scheitert das Ersetzen, solange jemand die Datei liest. Das dauert nur einen Moment. */
	private static void move(Path temp, Path file) throws IOException {
		for (int attempt = 0;; attempt++) {
			try {
				Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING);
				return;
			} catch (IOException e) {
				if (attempt == 5) throw e;
				try {
					Thread.sleep(20L);
				} catch (InterruptedException interrupted) {
					Thread.currentThread().interrupt();
					throw e;
				}
			}
		}
	}

	/** Alle abgleichbaren Werte als „datei.json#name“, wie im Launcher (shared-folder.ts). */
	public static Map<String, JsonElement> readAll() {
		List<String> files = new ArrayList<>(List.of("design.json", "minecraft.json"));
		try (DirectoryStream<Path> mods = Files.newDirectoryStream(file("mods"), "*.json")) {
			for (Path mod : mods) files.add("mods/" + mod.getFileName());
		} catch (IOException ignored) {
			// Noch keine Mod hat etwas gespeichert.
		}
		Map<String, JsonElement> all = new HashMap<>();
		for (String name : files) {
			if (!FILE.matcher(name).matches()) continue;
			for (Map.Entry<String, JsonElement> e : read(name).entrySet()) {
				if (!e.getKey().startsWith(LOCAL)) all.put(name + "#" + e.getKey(), e.getValue());
			}
		}
		return all;
	}

	/** Schreibt Werte aus dem Abgleich. Gibt die Namen zurück, die nicht zu diesem Ordner gehören. */
	public static List<String> writeAll(Map<String, JsonElement> values) {
		Map<String, JsonObject> files = new HashMap<>();
		List<String> other = new ArrayList<>();
		values.forEach((id, value) -> {
			int at = id.indexOf('#');
			String key = id.substring(at + 1);
			if (at < 0 || !FILE.matcher(id.substring(0, at)).matches() || key.isEmpty() || key.startsWith(LOCAL)) other.add(id);
			else files.computeIfAbsent(id.substring(0, at), k -> new JsonObject()).add(key, value);
		});
		files.forEach(SharedFolder::change);
		return other;
	}

	/** Zeitpunkt der letzten Änderung, 0 ohne Datei. */
	static long changed(String name) {
		try {
			return Files.getLastModifiedTime(file(name)).toMillis();
		} catch (IOException e) {
			return 0L;
		}
	}
}
