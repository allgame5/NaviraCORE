package eu.codeflash.naviracore.crypto;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;

/** Inhalt, den nur dieser PC lesen kann. Dasselbe Format wie im Launcher (message-keys.ts, sealLocal). */
public final class LocalBox {
	private LocalBox() {
	}

	private static byte[] info(String purpose) {
		return Crypto.utf8("navira local v1|" + purpose);
	}

	public static String seal(String purpose, String plain) throws IOException, GeneralSecurityException {
		return Crypto.b64(Crypto.seal(DeviceKey.get(), info(purpose), Crypto.utf8(plain)));
	}

	public static String open(String purpose, String box) throws IOException, GeneralSecurityException {
		return new String(Crypto.open(DeviceKey.get(), info(purpose), Crypto.unb64(box.trim())), StandardCharsets.UTF_8);
	}
}
