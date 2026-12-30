package eu.codeflash.naviracore.crypto;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonObject;
import com.google.gson.reflect.TypeToken;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Der eigene geheime Schlüssel und die bekannten Schlüssel der Freunde. Er verlässt diese Klasse nie: Andere Mods lassen
 * hier ver- und entschlüsseln. Auf der Festplatte liegt er nur mit dem {@link DeviceKey} verschlüsselt.
 * Liegt im Benutzerordner und nicht in der Minecraft-Instanz, damit alle Versionen denselben Schlüssel nutzen.
 */
public final class MessageKeys {
	private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
	private static final int VERSION = 2;
	private static final int HEAD = 1 + 2 * Crypto.KEY;
	private static final int PAD = 64;

	public record Opened(String uid, String text, String imageKey) {}

	/** Der eigene Schlüssel, verpackt für genau ein anderes Gerät. */
	public record Handover(String key, String box) {}

	private final Path dir;
	private final Runnable changed;
	private final PrivateKey secret;
	private final byte[] mine;
	/** Eigene Schlüssel, öffentlich → geheim: der aktuelle und frühere. Mit den früheren bleiben Nachrichten an andere PCs lesbar. */
	private final Map<String, PrivateKey> own = new HashMap<>();
	/** Person → Schlüssel, denen vertraut wird; der letzte ist der aktuelle. */
	private final Map<String, List<String>> trusted;
	private final Map<String, byte[]> chatKeys = new HashMap<>();

	/** changed: wird aufgerufen, wenn sich bestätigte Schlüssel ändern. */
	public MessageKeys(Path dir, Runnable changed) throws IOException {
		this.dir = dir;
		this.changed = changed;
		Files.createDirectories(dir);
		restrict(dir, "rwx------");
		Path file = dir.resolve("identity.json");
		try {
			if (!Files.exists(file)) create(file);
			JsonObject o = GSON.fromJson(Files.readString(file), JsonObject.class);
			// Bis NaviraSOCIALS 1.7 lag der Schlüssel offen in der Datei.
			if (o.has("secret")) o = protect(file, o);
			secret = readPair(o);
			mine = Crypto.unb64(o.get("public").getAsString());
			own.put(Crypto.b64(mine), secret);
		} catch (GeneralSecurityException | RuntimeException e) {
			// Nicht still ersetzen: Sonst wären alle alten Nachrichten verloren.
			throw new IOException("Schlüsseldatei beschädigt: " + file, e);
		}
		loadFormer();
		trusted = loadTrusted();
	}

	/** Verschlüsselt einen offen gespeicherten Schlüssel. Die Datei wird erst ersetzt, wenn das Ergebnis geprüft ist. */
	private static JsonObject protect(Path file, JsonObject open) throws IOException, GeneralSecurityException {
		JsonObject sealed = sealPair(Crypto.unb64(open.get("secret").getAsString()), open.get("public").getAsString());
		readPair(sealed);
		replace(file, sealed.deepCopy());
		return sealed;
	}

	/** Dasselbe Format wie im Launcher (socials-crypto.ts, sealPair). */
	private static JsonObject sealPair(byte[] secret, String open) throws IOException, GeneralSecurityException {
		JsonObject o = new JsonObject();
		o.addProperty("hinweis", "Geheim! Gib diese Datei niemandem. Sie wird von NaviraCORE verschlüsselt.");
		o.addProperty("public", open);
		o.addProperty("sealed", Crypto.b64(Crypto.seal(DeviceKey.get(), pairInfo(open), secret)));
		return o;
	}

	private static byte[] pairInfo(String open) {
		return Crypto.utf8("naviracore key v1|" + open);
	}

	private static PrivateKey readPair(JsonObject o) throws IOException, GeneralSecurityException {
		String open = o.get("public").getAsString();
		byte[] secret = o.has("secret") ? Crypto.unb64(o.get("secret").getAsString())
			: Crypto.open(DeviceKey.get(), pairInfo(open), Crypto.unb64(o.get("sealed").getAsString()));
		PrivateKey key = KeyFactory.getInstance("X25519").generatePrivate(new PKCS8EncodedKeySpec(secret));
		// Passen die beiden Hälften zusammen?
		KeyPair probe = Crypto.newKeyPair();
		if (!Arrays.equals(Crypto.agree(key, Crypto.raw(probe.getPublic())), Crypto.agree(probe.getPrivate(), Crypto.unb64(open)))) {
			throw new GeneralSecurityException("Schlüssel passen nicht zusammen");
		}
		return key;
	}

	private static void replace(Path file, JsonObject content) throws IOException {
		Path tmp = Files.createTempFile(file.getParent(), "keys", ".tmp");
		try {
			restrict(tmp, "rw-------");
			Files.writeString(tmp, GSON.toJson(content));
			Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
		} finally {
			Files.deleteIfExists(tmp);
		}
	}

	/** Schreibt der Launcher, wenn er die Schlüssel mehrerer PCs zusammenführt. */
	private void loadFormer() {
		Path file = dir.resolve("former.json");
		if (!Files.exists(file)) return;
		try {
			for (JsonObject o : GSON.fromJson(Files.readString(file), JsonObject[].class)) own.putIfAbsent(o.get("public").getAsString(), readPair(o));
		} catch (IOException | GeneralSecurityException | RuntimeException e) {
			// Ohne sie fehlt nur ein Teil des alten Verlaufs.
			System.err.println("[NaviraCORE] Frühere Schlüssel nicht lesbar: " + e);
		}
	}

	private static void create(Path file) throws IOException, GeneralSecurityException {
		KeyPair k = Crypto.newKeyPair();
		JsonObject o = sealPair(k.getPrivate().getEncoded(), Crypto.b64(Crypto.raw(k.getPublic())));
		Path tmp = Files.createTempFile(file.getParent(), "identity", ".tmp");
		try {
			restrict(tmp, "rw-------");
			Files.writeString(tmp, GSON.toJson(o));
			Files.move(tmp, file); // schlägt fehl, wenn ein zweites Spiel schneller war
		} catch (FileAlreadyExistsException ignored) {
			// dann gilt dessen Schlüssel
		} finally {
			Files.deleteIfExists(tmp);
		}
	}

	private static void restrict(Path p, String rights) throws IOException {
		try {
			Files.setPosixFilePermissions(p, PosixFilePermissions.fromString(rights));
		} catch (UnsupportedOperationException ignored) {
			// Windows: Der Benutzerordner ist bereits nur für den Benutzer lesbar.
		}
	}

	private Map<String, List<String>> loadTrusted() throws IOException {
		Path file = dir.resolve("trusted.json");
		if (!Files.exists(file)) return new HashMap<>();
		try {
			Map<String, List<String>> m = GSON.fromJson(Files.readString(file), new TypeToken<Map<String, List<String>>>() {}.getType());
			return m == null ? new HashMap<>() : new HashMap<>(m);
		} catch (RuntimeException e) {
			throw new IOException("Schlüsseldatei beschädigt: " + file, e);
		}
	}

	private void saveTrusted() {
		try {
			Path tmp = dir.resolve("trusted.json.tmp");
			Files.writeString(tmp, GSON.toJson(trusted), StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE);
			Files.move(tmp, dir.resolve("trusted.json"), StandardCopyOption.REPLACE_EXISTING);
			changed.run();
		} catch (IOException e) {
			throw new java.io.UncheckedIOException(e);
		}
	}

	/**
	 * Packt den geheimen Schlüssel und die bestätigten Schlüssel der Freunde für ein neues Gerät ein.
	 * Nur wer den passenden geheimen Schlüssel zu theirKey hat, bekommt den Inhalt wieder heraus.
	 */
	public Handover handover(String theirKey) throws GeneralSecurityException {
		KeyPair fresh = Crypto.newKeyPair();
		String mineFresh = Crypto.b64(Crypto.raw(fresh.getPublic()));
		byte[] shared = Crypto.agree(fresh.getPrivate(), Crypto.unb64(theirKey));
		byte[] key = Crypto.hkdf(shared, Crypto.utf8("navirasocials pair v1|" + theirKey + "|" + mineFresh), 32);
		JsonObject o = new JsonObject();
		o.addProperty("secret", Crypto.b64(secret.getEncoded()));
		o.addProperty("public", Crypto.b64(mine));
		o.add("trusted", GSON.toJsonTree(trusted));
		return new Handover(mineFresh, Crypto.b64(Crypto.seal(key, Crypto.utf8("pair"), Crypto.utf8(o.toString()))));
	}

	public String publicKey() {
		return Crypto.b64(mine);
	}

	// ---------------------------------------------------------------- Vertrauen

	/** Den ersten Schlüssel einer Person merken; spätere Änderungen müssen bestätigt werden. */
	public void observe(String person, String key) {
		if (key.isEmpty() || trusted.containsKey(person)) return;
		trust(person, key);
	}

	public void trust(String person, String key) {
		try {
			// Der Launcher schreibt dieselbe Datei. Was er ergänzt hat, darf nicht verloren gehen.
			loadTrusted().forEach((who, keys) -> {
				List<String> l = trusted.computeIfAbsent(who, k -> new ArrayList<>());
				List<String> merged = new ArrayList<>(l);
				merged.removeAll(keys);
				merged.addAll(keys);
				trusted.put(who, merged);
			});
		} catch (IOException e) {
			throw new java.io.UncheckedIOException(e);
		}
		List<String> l = trusted.computeIfAbsent(person, k -> new ArrayList<>());
		l.remove(key);
		l.add(key);
		saveTrusted();
	}

	public boolean isCurrent(String person, String key) {
		List<String> l = trusted.get(person);
		return l != null && !l.isEmpty() && !key.isEmpty() && l.get(l.size() - 1).equals(key);
	}

	/** Beide Seiten sehen dieselben 30 Ziffern, solange niemand dazwischen sitzt. */
	public String safetyCode(String me, String person, String key) {
		String a = me + ":" + Crypto.b64(mine);
		String b = person + ":" + key;
		try {
			byte[] h = MessageDigest.getInstance("SHA-512").digest(Crypto.utf8("navirasocials code|" + sorted(a, b)));
			StringBuilder out = new StringBuilder();
			for (int i = 0; i < 6; i++) {
				long v = 0;
				for (int k = 0; k < 5; k++) v = v << 8 | h[i * 5 + k] & 0xff;
				out.append(i == 0 ? "" : " ").append(String.format("%05d", v % 100000));
			}
			return out.toString();
		} catch (GeneralSecurityException e) {
			throw new IllegalStateException(e);
		}
	}

	private static String sorted(String a, String b) {
		return a.compareTo(b) < 0 ? a + "|" + b : b + "|" + a;
	}

	// ---------------------------------------------------------------- Nachrichten

	private byte[] chatKey(String me, String other) throws GeneralSecurityException {
		byte[] k = chatKeys.get(me + "|" + other);
		if (k == null) {
			byte[] theirs = Crypto.unb64(other);
			k = Crypto.hkdf(Crypto.agree(own.get(me), theirs), Crypto.utf8("navirasocials chat v2|" + sorted(me, other)), 32);
			chatKeys.put(me + "|" + other, k);
		}
		return k;
	}

	/** Alles, was der Server offen sieht, wird mitgesichert: Er kann nichts umhängen oder vertauschen. */
	private static byte[] bind(String from, String to, String image, byte[] head) {
		return Crypto.concat(Crypto.utf8("msg|" + from + "|" + to + "|" + image + "|"), head);
	}

	public String seal(String me, String to, String key, String text, String image, String imageKey) throws GeneralSecurityException {
		JsonObject o = new JsonObject();
		o.addProperty("i", UUID.randomUUID().toString());
		o.addProperty("t", text);
		o.addProperty("k", imageKey);
		byte[] plain = Crypto.utf8(o.toString());
		int full = (plain.length + PAD - 1) / PAD * PAD; // Länge verschleiern
		byte[] padded = Arrays.copyOf(plain, full);
		Arrays.fill(padded, plain.length, full, (byte) ' ');
		byte[] head = Crypto.concat(new byte[] {VERSION}, mine, Crypto.unb64(key));
		return Crypto.b64(Crypto.concat(head, Crypto.seal(chatKey(publicKey(), key), bind(me, to, image, head), padded)));
	}

	/** Liefert null, wenn die Nachricht nicht lesbar oder nicht echt ist. */
	public Opened open(String me, String from, String to, String image, String box) {
		try {
			byte[] b = Crypto.unb64(box);
			if (b.length < HEAD || b[0] != VERSION) return null;
			boolean own = from.equals(me);
			String sender = Crypto.b64(Arrays.copyOfRange(b, 1, 1 + Crypto.KEY));
			String receiver = Crypto.b64(Arrays.copyOfRange(b, 1 + Crypto.KEY, HEAD));
			String other = own ? receiver : sender;
			String ours = own ? sender : receiver;
			if (!this.own.containsKey(ours)) return null; // für einen eigenen Schlüssel, den es hier nicht gibt
			if (!trusted.getOrDefault(own ? to : from, List.of()).contains(other)) return null;
			byte[] head = Arrays.copyOf(b, HEAD);
			byte[] plain = Crypto.open(chatKey(ours, other), bind(from, to, image, head), Arrays.copyOfRange(b, HEAD, b.length));
			JsonObject o = GSON.fromJson(new String(plain, java.nio.charset.StandardCharsets.UTF_8), JsonObject.class);
			String text = o.get("t").getAsString().replaceAll("[\\p{Cntrl}§&&[^\n]]", "");
			return new Opened(o.get("i").getAsString(), text.length() > 1000 ? text.substring(0, 1000) : text, o.get("k").getAsString());
		} catch (GeneralSecurityException | RuntimeException e) {
			return null;
		}
	}

	// ---------------------------------------------------------------- Calls

	/** Pro Call neue Schlüssel, die nie gespeichert werden: Aufgezeichneter Datenverkehr bleibt für immer unlesbar. */
	public CallCipher call(String callId, String caller, String callee, boolean iCall, String friendKey, KeyPair fresh, String theirFresh)
			throws GeneralSecurityException {
		String myFresh = Crypto.b64(Crypto.raw(fresh.getPublic()));
		byte[] shared = Crypto.concat(Crypto.agree(fresh.getPrivate(), Crypto.unb64(theirFresh)), Crypto.agree(secret, Crypto.unb64(friendKey)));
		String info = String.join("|", "navirasocials call v2", callId, caller, callee,
			iCall ? publicKey() : friendKey, iCall ? friendKey : publicKey(), iCall ? myFresh : theirFresh, iCall ? theirFresh : myFresh);
		byte[] k = Crypto.hkdf(shared, Crypto.utf8(info), 64);
		byte[] a = Arrays.copyOf(k, 32);
		byte[] b = Arrays.copyOfRange(k, 32, 64);
		return iCall ? new CallCipher(a, b) : new CallCipher(b, a);
	}

	/** Verschlüsselt Sprachpakete. Jede Nummer gilt nur einmal, alte Pakete lassen sich also nicht wieder abspielen. */
	public static final class CallCipher {
		private static final byte[] AAD = Crypto.utf8("voice");
		private final byte[] out;
		private final byte[] in;
		private long sent;
		private long received;

		CallCipher(byte[] out, byte[] in) {
			this.out = out;
			this.in = in;
		}

		public synchronized byte[] seal(byte[] pcm) throws GeneralSecurityException {
			long n = ++sent;
			byte[] ct = Crypto.gcm(javax.crypto.Cipher.ENCRYPT_MODE, out, nonce(n), AAD, pcm, 0, pcm.length);
			return ByteBuffer.allocate(8 + ct.length).putLong(n).put(ct).array();
		}

		public synchronized byte[] open(byte[] packet) {
			if (packet.length < 24) return null;
			long n = ByteBuffer.wrap(packet).getLong();
			if (n <= received) return null;
			try {
				byte[] pcm = Crypto.gcm(javax.crypto.Cipher.DECRYPT_MODE, in, nonce(n), AAD, packet, 8, packet.length - 8);
				received = n;
				return pcm;
			} catch (GeneralSecurityException e) {
				return null;
			}
		}

		private static byte[] nonce(long n) {
			return ByteBuffer.allocate(12).putInt(0).putLong(n).array();
		}
	}
}
