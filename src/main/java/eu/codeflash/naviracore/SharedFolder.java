package eu.codeflash.naviracore;

import java.io.IOException;
import java.io.Reader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Map;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

/**
 * Der gemeinsame Ordner aller Navira-Mods und des Launchers, normalerweise {@code ~/.navira}. Hier gelten die Einstellungen
 * für jede Instanz, und der Launcher gleicht sie mit anderen PCs ab. Aufbau: siehe README des Launchers.
 */
public final class SharedFolder {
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

			Files.createDirectories(file.getParent());
			Path temp = Files.createTempFile(file.getParent(), "navira", ".tmp");

			try {
				Files.writeString(temp, GSON.toJson(all));
				replace(temp, file);
			} finally {
				Files.deleteIfExists(temp);
			}
		} catch (IOException e) {
			System.err.println("[NaviraCORE] " + file + " nicht gespeichert: " + e);
		}
	}

	/** Unter Windows scheitert das Ersetzen, solange jemand die Datei liest. Das dauert nur einen Moment. */
	private static void replace(Path temp, Path file) throws IOException {
		for (int attempt = 0;; attempt++) {
			try {
				Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING);
				return;
			} catch (IOException e) {
				if (attempt == 5) {
					throw e;
				}

				try {
					Thread.sleep(20L);
				} catch (InterruptedException interrupted) {
					Thread.currentThread().interrupt();
					throw e;
				}
			}
		}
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
