package eu.codeflash.naviracore.sync;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import eu.codeflash.naviracore.crypto.Crypto;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509ExtendedTrustManager;
import java.io.IOException;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.time.Duration;
import java.util.Base64;
import java.util.HexFormat;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Verbindung zum Sync-Server, geprüft über den Fingerabdruck in der Adresse „host:port#fingerabdruck“. */
final class SyncServer {
	private static final Pattern ADDRESS = Pattern.compile("([\\w.-]+):(\\d{1,5})(?:#([\\w-]{43}))?");

	final String pin;
	private final String base;
	private final HttpClient http;

	SyncServer(String address) throws GeneralSecurityException {
		Matcher m = ADDRESS.matcher(address);
		if (!m.matches()) throw new GeneralSecurityException("Ungültige Adresse des Sync-Servers");
		pin = m.group(3) == null ? "" : m.group(3);
		if (pin.isEmpty() && !m.group(1).matches("localhost|127\\.0\\.0\\.1")) throw new GeneralSecurityException("In der Adresse fehlt der Fingerabdruck");
		base = (pin.isEmpty() ? "http://" : "https://") + m.group(1) + ":" + m.group(2);
		HttpClient.Builder b = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(10));
		if (!pin.isEmpty()) {
			SSLContext tls = SSLContext.getInstance("TLSv1.3");
			tls.init(null, new TrustManager[] {new Pinned(pin)}, null);
			b.sslContext(tls);
		}
		http = b.build();
	}

	HttpResponse<byte[]> request(String method, String path, byte[] body, String... headers) throws IOException, InterruptedException {
		HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(base + path)).timeout(Duration.ofSeconds(20))
			.method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofByteArray(body));
		if (headers.length > 0) b.headers(headers);
		return http.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
	}

	/** Meldet sich über Mojang an. Die Antwort enthält den Zugang {@code token}. */
	JsonObject signIn(String name, CoreSync.Login login) throws IOException, InterruptedException, GeneralSecurityException {
		HttpResponse<byte[]> first = request("POST", "/login", null);
		if (first.statusCode() != 200) throw new IOException("Anmeldung abgelehnt (" + first.statusCode() + ")");
		String nonce = json(first).get("nonce").getAsString();
		login.join(loginHash(nonce));
		HttpResponse<byte[]> r = request("POST", "/login", null, "x-nonce", nonce, "x-name", name);
		if (r.statusCode() != 200) throw new IOException("Anmeldung abgelehnt (" + r.statusCode() + ")");
		return json(r);
	}

	static JsonObject json(HttpResponse<byte[]> r) {
		return JsonParser.parseString(new String(r.body(), StandardCharsets.UTF_8)).getAsJsonObject();
	}

	/** Muss exakt so auch im Server stehen (app.js, loginHash). */
	String loginHash(String nonce) throws GeneralSecurityException {
		return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-1").digest(Crypto.utf8("naviracore|" + nonce + "|" + pin)));
	}

	/** Das Zertifikat ist selbst erstellt. Statt einer Zertifizierungsstelle zählt genau dieser eine Schlüssel. */
	private static final class Pinned extends X509ExtendedTrustManager {
		private final String pin;

		Pinned(String pin) {
			this.pin = pin;
		}

		private void check(X509Certificate[] chain) throws CertificateException {
			try {
				byte[] hash = MessageDigest.getInstance("SHA-256").digest(chain[0].getPublicKey().getEncoded());
				if (Base64.getUrlEncoder().withoutPadding().encodeToString(hash).equals(pin)) return;
			} catch (GeneralSecurityException e) {
				throw new CertificateException(e);
			}
			throw new CertificateException("Der Sync-Server hat einen anderen Schlüssel als erwartet");
		}

		@Override
		public void checkServerTrusted(X509Certificate[] chain, String type, SSLEngine engine) throws CertificateException {
			check(chain);
		}

		@Override
		public void checkServerTrusted(X509Certificate[] chain, String type, Socket socket) throws CertificateException {
			check(chain);
		}

		@Override
		public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
			check(chain);
		}

		@Override
		public void checkClientTrusted(X509Certificate[] chain, String type, SSLEngine engine) throws CertificateException {
			throw new CertificateException();
		}

		@Override
		public void checkClientTrusted(X509Certificate[] chain, String type, Socket socket) throws CertificateException {
			throw new CertificateException();
		}

		@Override
		public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
			throw new CertificateException();
		}

		@Override
		public X509Certificate[] getAcceptedIssuers() {
			return new X509Certificate[0];
		}
	}
}
