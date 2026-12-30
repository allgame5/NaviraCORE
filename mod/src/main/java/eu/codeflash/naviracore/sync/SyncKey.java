package eu.codeflash.naviracore.sync;

import eu.codeflash.naviracore.crypto.Crypto;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.HexFormat;

/** Aus dem Sync-Code abgeleiteter Schlüssel. Muss zum Launcher passen (sync-crypto.ts). */
final class SyncKey {
	/** Kennung des Schlüssels für den Server. Sie verrät nichts über den Schlüssel selbst. */
	final String kid;
	private final byte[] key;
	private final String uuid;

	SyncKey(String code, String uuid) throws GeneralSecurityException {
		this.uuid = uuid;
		key = derive(code, "key", 32);
		kid = HexFormat.of().formatHex(derive(code, "id", 16));
	}

	private byte[] derive(String code, String purpose, int length) throws GeneralSecurityException {
		return Crypto.hkdf(Crypto.utf8(code), Crypto.utf8("navira sync v1|" + purpose + "|" + uuid), length);
	}

	/** Die Nummer des Stands ist mitgesichert: Der Server kann keinen alten Stand als neuen ausgeben. */
	private byte[] info(long rev) {
		return Crypto.utf8("navira sync v1|" + uuid + "|" + rev);
	}

	byte[] seal(long rev, String plain) throws GeneralSecurityException {
		return Crypto.seal(key, info(rev), Crypto.utf8(plain));
	}

	String open(long rev, byte[] box) throws GeneralSecurityException {
		return new String(Crypto.open(key, info(rev), box), StandardCharsets.UTF_8);
	}
}
