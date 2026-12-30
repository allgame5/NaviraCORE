package eu.codeflash.naviracore.crypto;

import eu.codeflash.naviracore.SharedFolder;

import java.io.IOException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFilePermissions;

/**
 * Schlüssel dieses PCs, mit dem alle anderen geheimen Schlüssel auf der Festplatte verschlüsselt sind. Launcher und Mods
 * nutzen denselben. Er liegt getrennt von ihnen und wird nie abgeglichen: Eine kopierte Schlüsseldatei allein ist wertlos.
 */
final class DeviceKey {
	private static byte[] key;

	private DeviceKey() {
	}

	static synchronized byte[] get() throws IOException {
		if (key == null) key = load(SharedFolder.file("keys/device.key"));
		return key.clone();
	}

	private static byte[] load(Path file) throws IOException {
		if (!Files.exists(file)) {
			Files.createDirectories(file.getParent());
			restrict(file.getParent(), "rwx------");
			try {
				Files.writeString(file, Crypto.b64(Crypto.random(32)), StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
				restrict(file, "rw-------");
			} catch (FileAlreadyExistsException ignored) {
				// Der Launcher oder ein zweites Spiel war schneller, dann gilt dessen Schlüssel.
			}
		}
		for (int attempt = 0;; attempt++) {
			String text = Files.readString(file).trim();
			if (text.length() == 44) return Crypto.unb64(text);
			// Ein anderer Prozess schreibt ihn vielleicht gerade. Ein beschädigter wird nie still ersetzt.
			if (attempt == 20) throw new IOException("Geräteschlüssel beschädigt: " + file);
			try {
				Thread.sleep(25L);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
				throw new IOException(e);
			}
		}
	}

	private static void restrict(Path path, String rights) throws IOException {
		try {
			Files.setPosixFilePermissions(path, PosixFilePermissions.fromString(rights));
		} catch (UnsupportedOperationException ignored) {
			// Windows: Der Benutzerordner ist bereits nur für den Benutzer lesbar.
		}
	}
}
