package eu.codeflash.naviracore;

import com.google.gson.JsonObject;

/** Startet die Leitung ohne Fabric, das es außerhalb des Spiels nicht gibt. */
public final class LinkProbe {
	private LinkProbe() {
	}

	public static void start() {
		LauncherLink.start(new JsonObject());
	}
}
