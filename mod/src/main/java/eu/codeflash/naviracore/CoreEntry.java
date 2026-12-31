package eu.codeflash.naviracore;

import com.google.gson.JsonObject;
import eu.codeflash.naviracore.sync.CoreSync;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.loader.api.FabricLoader;
import net.fabricmc.loader.api.ModContainer;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

/** Einstieg für Fabric. Getrennt von {@link NaviraCore}, damit andere Mods dafür keine Fabric-Klassen brauchen. */
public final class CoreEntry implements ClientModInitializer {
	@Override
	public void onInitializeClient() {
		JsonObject mods = new JsonObject();
		for (ModContainer mod : FabricLoader.getInstance().getAllMods()) {
			String id = mod.getMetadata().getId();
			if (id.equals("naviracore") || id.equals("navirasocials") || id.equals("naviramenus") || id.equals("naviraclient")) {
				mods.addProperty(id, mod.getMetadata().getVersion().getFriendlyString());
			}
		}
		LauncherLink.start(mods);
		// Aus den Startargumenten, denn die Klassen von Minecraft heißen in jeder Version anders.
		String[] args = FabricLoader.getInstance().getLaunchArguments(false);
		String uuid = argument(args, "--uuid");
		String name = argument(args, "--username");
		String access = argument(args, "--accessToken");
		if (uuid.replace("-", "").matches("[0-9a-fA-F]{32}") && !name.isEmpty() && access.length() > 20) {
			CoreSync.Login login = id -> join(access, uuid.replace("-", ""), id);
			new CoreSync(uuid, name, login, LauncherLink::expected).start();
			NaviraCore.signedIn(name, login);
		}
	}

	private static String argument(String[] args, String name) {
		for (int i = 0; i < args.length - 1; i++) if (args[i].equals(name)) return args[i + 1];
		return "";
	}

	/** Wie beim Betreten eines Minecraft-Servers: Der Zugang geht nur an Mojang. */
	private static void join(String access, String uuid, String serverId) throws IOException, InterruptedException {
		JsonObject o = new JsonObject();
		o.addProperty("accessToken", access);
		o.addProperty("selectedProfile", uuid);
		o.addProperty("serverId", serverId);
		HttpResponse<Void> r = HttpClient.newHttpClient().send(
			HttpRequest.newBuilder(URI.create("https://sessionserver.mojang.com/session/minecraft/join")).timeout(Duration.ofSeconds(15))
				.header("content-type", "application/json").POST(HttpRequest.BodyPublishers.ofString(o.toString())).build(),
			HttpResponse.BodyHandlers.discarding());
		if (r.statusCode() / 100 != 2) throw new IOException("Minecraft hat die Anmeldung nicht bestätigt (" + r.statusCode() + ")");
	}
}
