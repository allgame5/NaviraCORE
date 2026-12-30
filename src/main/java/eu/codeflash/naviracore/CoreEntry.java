package eu.codeflash.naviracore;

import net.fabricmc.api.ClientModInitializer;

/** Einstieg für Fabric. Getrennt von {@link NaviraCore}, damit andere Mods dafür keine Fabric-Klassen brauchen. */
public final class CoreEntry implements ClientModInitializer {
	@Override
	public void onInitializeClient() {
		LauncherLink.start();
	}
}
